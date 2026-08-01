// ==========================================
// SELECTOR — единственное место, где принимаются решения
// ==========================================
// Director-слой. Читает факты из worldModel, сравнивает с таймерами/намерением
// и выполняет переходы, дёргая действия из execution (servo). Макро-фаза здесь
// только DORMANT/ACTIVE; что делает живой моб — задаёт session.intent.
//
// ВАЖНО (эскалация): session.intent — это ТЮНЕНАЯ КОПИЯ (escalation.tune), не
// синглтон INTENTS.X. Поэтому диспетчер сравнивает по intent.name, НЕ по ===.
// setIntent прогоняет базовое намерение через tune по текущей стадии игрока.
//
// Отображение старого FSM на новую модель:
//   SPAWN_PENDING -> DORMANT (intent != WITHDRAW)      ждём стартового спавна
//   HUNTING       -> ACTIVE  + STALK
//   BURROW_WATCH  -> ACTIVE  + SIEGE
//   COOLDOWN      -> DORMANT (intent == WITHDRAW)       моб убран, кулдаун до респавна

import { EntityState, TIMERS, SPAWN, LIGHT_RECOIL_DIST, LIGHT_RECOIL_STRENGTH, LIGHT_DELAY_TICKS, LIGHT_ENGAGE_DIST, LIGHT_ENGAGE_MARGIN, HEARTH, MAIN_TICK_UPDATE, SAFE_ZONE_HYSTERESIS } from "../config";
import { INTENTS } from "./intents";
import { updateBurrowDetection, updatePerception, getLarsenEntities } from "./worldModel";
import { computeSpawnPos } from "./spawn";
import { tune, getStage } from "./escalation";
import { updateLightContext } from "./light";
import { refreshBase } from "./base";
import { updateDecay } from "./decay";
import { tickBurn, isHearthProtected } from "./hearth";
import {
    spawnMob, despawnMob, removeMob, triggerMobEvent, applyIntent, setCombatGroup, pushAwayFrom
} from "../servo/execution";
import { horizontalDistance } from "../geometry";
import { directorSession } from "../session";

/**
 * Один тик Директора для одного игрока. Вызывается из главного цикла main.js.
 */
export function runSelector(player, session) {
    const isEnclosed = updateBurrowDetection(player, session);
    updatePerception(player, session);    // сенс «игрок видит моба» -> session.seenByPlayer
    updateLightContext(player, session);  // свет -> session.light {playerSafe, daylight, ...}
    refreshBase(player, session);         // якорь базы (источник) -> session.base (мост в servo)
    tickBurn(player, session);            // очаг горит: тает session.base.fuel (независимо от FSM)
    updateDecay(player, session);         // §4 потребитель-стаб: читает session.base, гейт по exists

    if (session.state === EntityState.DORMANT) {
        runDormant(player, session);
        return;
    }

    // ACTIVE — светобоязнь может сменить намерение/поведение ДО обычного диспетчера.
    resolveLightBehavior(player, session);
    runActiveIntent(player, session, isEnclosed);
    resolveCombatGate(session); // гейт летальности по свету (единый владелец combat-группы)
}

/**
 * Классифицирует «световую зону» игрока в этот тик (сырое значение, до гистерезиса).
 *   day    — открытый день (пассивный OBSERVE).
 *   hearth — у горящего очага (истинная граница).
 *   light  — в ванильном свету (отсрочка: телеграф -> продавить).
 *   dark   — в тьме (охота).
 */
function classifyZone(player, session) {
    const L = session.light;
    if (L.daylight) return "day";
    if (isHearthProtected(player, session)) return "hearth";
    if (L.playerSafe) return "light";
    return "dark";
}

/**
 * Гистерезис зоны — АСИММЕТРИЧНЫЙ (термостат, как burrowCounter):
 *   - Вход в ЗАЩИТНУЮ зону (свет/очаг/день) применяется МГНОВЕННО: моб сразу отпрядывает/замирает
 *     и перестаёт бить прямо на входе в свет (без 2с додалбливания).
 *   - Вход в ОХОТУ (dark) — только когда dark продержалась SAFE_ZONE_HYSTERESIS оценок подряд. Так
 *     шаг в тень на границе не спускает моба в атаку мгновенно, и это гасит дёрганье при переходах
 *     туда-сюда (dark не набирает устойчивость -> committed держит последнюю защитную зону).
 */
function commitZone(session, raw) {
    if (raw !== "dark") {
        session.zonePending = raw;
        session.zoneCounter = 0;
        session.zone = raw;          // защитная зона — мгновенно
        return raw;
    }
    // raw === "dark": охота через гистерезис
    if (session.zonePending === "dark") {
        session.zoneCounter++;
    } else {
        session.zonePending = "dark";
        session.zoneCounter = 1;
    }
    if (session.zone === null || session.zoneCounter >= SAFE_ZONE_HYSTERESIS) {
        session.zone = "dark";
    }
    return session.zone;
}

// Светобоязнь МОДИФИЦИРУЕТ только охотничьи намерения. SIEGE/OBSERVE/WITHDRAW не трогаем — иначе
// слепой to_hunting клобберил бы их позу (напр. state_burrow_watch у SIEGE), а to_burrow_watch не
// снимает state_lightheld. День (OBSERVE) обрабатывается своей веткой отдельно, до этого гейта.
const LIGHT_FEAR_INTENTS = new Set(["STALK", "CHASE"]);

/** Сброс флагов удержания БЕЗ событий (светобоязнь неприменима: далёкий моб / не-охотничье намерение). */
function clearHoldState(session) {
    session.lightHeld = false;
    session.hearthHeld = false;
    session.pushedThrough = false;
    session.lightHoldTimer = 0;
}

/**
 * Возврат к нормальной охоте после удержания/продавливания — восстанавливает движение ПО НАМЕРЕНИЮ,
 * а не слепым to_hunting (фикс: CHASE не должен застревать на speed_match после света).
 *   CHASE  — не пасётся (paced=false) -> сразу вернуть рывок speed_catchup, иначе останется на 0.23 навсегда.
 *   STALK  — пасётся -> сброс pacingMode, пейсинг пересоберёт скорость по реальной дистанции.
 */
function resumeHunting(mob, session) {
    triggerMobEvent(mob, "lars_chase:to_hunting"); // снять state_lightheld, вернуть state_hunting (+speed_match)
    session.combatMode = null;
    if (session.intent.name === "CHASE") {
        triggerMobEvent(mob, "lars_chase:speed_catchup");
    } else {
        session.pacingMode = null;
    }
}

/**
 * Свет меняет ПОВЕДЕНИЕ моба. Два яруса света (HEARTH §0), приоритет в тике (одна транзакция).
 * Зона проходит через гистерезис (commitZone). Светобоязнь — реакция БЛИЖНЕГО контакта: применяется
 * только к охотничьим намерениям (LIGHT_FEAR_INTENTS) И только когда моб в пределах LIGHT_ENGAGE_DIST
 * от игрока — далёкий моб идёт по намерению, свет игрока за 40 блоков его не морозит. День — глобален.
 * Гейтит ПОЗУ/присутствие; летальность отдельно у resolveCombatGate + combatGuard.
 */
function resolveLightBehavior(player, session) {
    const mob = session.mob;
    if (!mob?.isValid) { clearHoldState(session); return; }

    const zone = commitZone(session, classifyZone(player, session));

    // 1. ДЕНЬ — глобальный пассивный режим (не зависит от дистанции моба).
    if (zone === "day") {
        clearHoldState(session);
        if (!session.daytime) enterObserve(player, session);
        return;
    }
    if (session.daytime) exitDaytime(player, session);

    // Гейт намерения (P2): светобоязнь только для охоты. Прочее (SIEGE и т.п.) — не трогаем позу.
    if (!LIGHT_FEAR_INTENTS.has(session.intent.name)) {
        clearHoldState(session);
        return;
    }

    // Гейт дистанции (P1): реакция ближнего контакта. Далеко -> моб идёт по намерению (не морозим).
    const dPlayer = horizontalDistance(player.location, mob.location);
    const held = session.lightHeld || session.hearthHeld || session.pushedThrough;
    // Гистерезис зацепа: зацепились -> держим до ENGAGE+MARGIN. Иначе recoil-отскок/дрожь у самой
    // границы мгновенно расцепляет -> моб дёргается свет<->охота (спам MATCH<->HOLDBACK + повторный "медлит").
    if (dPlayer > (held ? LIGHT_ENGAGE_DIST + LIGHT_ENGAGE_MARGIN : LIGHT_ENGAGE_DIST)) {
        if (held) resumeHunting(mob, session);
        clearHoldState(session);
        return;
    }

    // --- Моб в зоне ближнего контакта: применяем ярус света ---

    // 2. ОЧАГ (§4) — истинная граница: держим на RECOIL_DIST ОТ ОЧАГА, larsen НЕ продавливает.
    // session.base обязателен: committed-зона из-за гистерезиса может отставать от исчезновения базы.
    if (zone === "hearth" && session.base) {
        if (!session.hearthHeld) {
            triggerMobEvent(mob, "lars_chase:to_lightheld"); // заморозка: без замаха/наскока
            session.hearthHeld = true;
            session.lightHeld = false; session.pushedThrough = false; session.lightHoldTimer = 0;
            session.combatMode = null; session.pacingMode = null;
            console.log(`[larsen] очаг: удержан у базы (fuel=${session.base.fuel.toFixed(1)})`);
        }
        // FUTURE (§4 ловушка#4): условие fuel>0 — врезка продавливания очага позже (нужен арсенал ответа).
        if (horizontalDistance(session.base.pos, mob.location) < HEARTH.RECOIL_DIST) {
            pushAwayFrom(mob, session.base.pos, HEARTH.RECOIL_STRENGTH);
        }
        return;
    }
    if (session.hearthHeld) { resumeHunting(mob, session); session.hearthHeld = false; return; }

    // 3. ВАНИЛЬНЫЙ СВЕТ (§1) — поведение зависит от намерения (STALK держит дистанцию, CHASE продавливает).
    if (zone === "light") {
        if (session.intent.name === "CHASE") {
            // CHASE — рывок на убийство: свет лишь ОТСРОЧИВАЕТ (телеграф), затем ПРОДАВЛИВАЕТ вплотную
            // (безвреден в свету, летален в тьме). Продукт света (§1) — закрывает бэкдор со светокамнем.
            if (session.pushedThrough) return;
            if (!session.lightHeld) {
                triggerMobEvent(mob, "lars_chase:to_lightheld");
                session.lightHeld = true; session.lightHoldTimer = 0; session.combatMode = null;
                if (dPlayer < LIGHT_RECOIL_DIST) pushAwayFrom(mob, player.location, LIGHT_RECOIL_STRENGTH);
                console.log(`[larsen] CHASE-кромка: медлит (телеграф ${LIGHT_DELAY_TICKS}т)`);
                return;
            }
            session.lightHoldTimer += MAIN_TICK_UPDATE;
            if (session.lightHoldTimer >= LIGHT_DELAY_TICKS) {
                session.lightHeld = false; session.pushedThrough = true;
                resumeHunting(mob, session); // CHASE -> speed_catchup, идёт сквозь
                console.log(`[larsen] CHASE-кромка: продавил (идёт сквозь)`);
            } else if (dPlayer < LIGHT_RECOIL_DIST) {
                pushAwayFrom(mob, player.location, LIGHT_RECOIL_STRENGTH);
            }
            return;
        }
        // STALK (и прочие охотничьи) — сталкер НЕ лезет вплотную: свет = БАРЬЕР ДИСТАНЦИИ. Держит
        // кромку (без замаха), отпрядывает лишь если игрок подошёл вплотную. НЕ продавливает —
        // снижать дистанцию до нуля противоречит самой концепции STALK (дистанция 15-35).
        if (!session.lightHeld) {
            triggerMobEvent(mob, "lars_chase:to_lightheld");
            session.lightHeld = true; session.lightHoldTimer = 0;
            session.combatMode = null; session.pacingMode = null;
            console.log(`[larsen] кромка света: STALK держит дистанцию (не продавливает)`);
        }
        if (dPlayer < LIGHT_RECOIL_DIST) pushAwayFrom(mob, player.location, LIGHT_RECOIL_STRENGTH);
        return;
    }
    if (session.lightHeld || session.pushedThrough) { resumeHunting(mob, session); clearHoldState(session); return; }

    // 4. ТЬМА (ближний контакт) — штатная охота, ничего не держим.
}

/**
 * Гейт летальности — ЕДИНСТВЕННЫЙ владелец combat-группы моба. Урон разрешён, только если
 * намерение его допускает (intent.melee) И игрок в темноте (!playerSafe). Группу шлём ТОЛЬКО
 * на смену режима (session.combatMode), иначе это triggerEvent каждый тик впустую.
 * Свет гейтит СТРОГО летальность — преследование/перцепцию/присутствие НЕ трогает (§3).
 */
function resolveCombatGate(session) {
    const mob = session.mob;
    if (!mob?.isValid) return;

    const desiredLethal = session.intent.melee && !session.light.playerSafe;
    if (desiredLethal !== session.combatMode) {
        setCombatGroup(mob, desiredLethal);
        session.combatMode = desiredLethal;
    }
}

// --- DORMANT: моба нет, ждём спавна --------------------------------------

function runDormant(player, session) {
    // Два вида ожидания: стартовое и пост-SIEGE кулдаун (intent == WITHDRAW).
    // Длительность WITHDRAW-кулдауна = тюненый intent.budget (стадия его укорачивает).
    const withdrawing = session.intent.name === "WITHDRAW";
    const wait = withdrawing ? session.intent.budget : TIMERS.SPAWN_PENDING;

    if (session.stateTimer < wait) return;

    if (withdrawing) {
        // Разблокировка close-approach — только после полноценного кулдауна.
        session.closeApproachUnlocked = true;
        player.setDynamicProperty("close_approach_unlocked", true);
        console.log(`[larsen] WITHDRAW истёк -> разблокирована close-approach, респавн в STALK`);
    }

    const pos = computeSpawnPos(player, session);
    if (!pos) return; // валидной точки за спиной нет — пробуем на следующем тике

    enterStalk(player, session, pos);
}

// --- ACTIVE: диспетчер по намерению --------------------------------------

function runActiveIntent(player, session, isEnclosed) {
    const name = session.intent.name;
    if (name === "STALK" || name === "OBSERVE") {
        // Оба «присутствуют и пасутся на дистанции» -> нужен backstop перманентности.
        ensureMobPresence(player, session);
        if (name === "STALK" && isEnclosed) enterSiege(player, session);
        // Вход STALK -> CHASE пока только через debug-форс (forceChase). Реальный
        // триггер (LOS/шум) — отдельный шаг.
    } else if (name === "SIEGE") {
        runSiege(player, session, isEnclosed);
    } else if (name === "CHASE") {
        runChase(player, session);
    }
}

/**
 * Бесшовный цикл присутствия (заменяет старый leash-телепорт, который «попал» мобом на
 * глазах). Держит иллюзию одного бессмертного моба: и появление, и исчезновение — вне FOV.
 *   1. Правило одного — подмести орфанов.
 *   2. Моба нет (умер/выгрузился) -> спавн за спиной в слепом конусе.
 *   3. Игрок оторвался > BREAKAWAY -> retiring; «смена декораций» происходит ТОЛЬКО когда
 *      моб вне поля зрения (seenByPlayer=false): despawn здесь + респавн за спиной.
 *   4. Игрок вернулся ближе RECOVER во время retiring -> отмена, тот же моб (без мигания).
 */
function ensureMobPresence(player, session) {
    reconcileSingleton(player, session);

    if (!session.mob?.isValid) {
        session.retiring = false;
        trySeamlessSpawn(player, session);
        return;
    }

    const dist = horizontalDistance(player.location, session.mob.location);
    if (dist > SPAWN.BREAKAWAY && !session.retiring) {
        session.retiring = true;
        console.log(`[larsen] retiring: отрыв d=${dist.toFixed(1)} > ${SPAWN.BREAKAWAY} — жду слепой зоны`);
    }

    if (session.retiring) {
        if (dist <= SPAWN.RECOVER) {
            session.retiring = false; // игрок вернулся — оставляем моба, ничего не мигает
            console.log(`[larsen] retiring отменён: игрок вернулся d=${dist.toFixed(1)} <= ${SPAWN.RECOVER}`);
        } else if (!session.seenByPlayer) {
            // моб вне поля зрения -> смена декораций: убрать здесь, родить за спиной
            console.log(`[larsen] смена декораций: моб вне FOV -> to_hidden + респавн`);
            despawnMob(session);
            trySeamlessSpawn(player, session);
            session.retiring = false;
        }
        // иначе моб ещё в FOV — ждём слепой зоны, моб продолжает как есть
    }
}

/**
 * Спавн за спиной в слепом конусе (spawn.js гарантирует точку вне FOV и на грунте).
 * Нет валидной точки в этот тик -> просто ждём следующего (моба нет — не страшно).
 */
function trySeamlessSpawn(player, session) {
    const pos = computeSpawnPos(player, session);
    if (!pos) return;
    spawnMob(player, session, pos, getStage(player));
    session.combatMode = null; // свежая сущность -> combat-группу пере-применит resolveCombatGate
    console.log(`[larsen] бесшовный спавн за спиной: d=${horizontalDistance(player.location, pos).toFixed(1)} стадия=${getStage(player)}`);
}

/**
 * Правило одного: держим ровно один живой Ларсен на сессию. keep-set — все валидные
 * session.mob активных сессий (SP -> один); любой прочий Ларсен в измерении = орфан
 * (релоад/дубль), убираем. getEntities видит только загруженные чанки — этого достаточно.
 */
function reconcileSingleton(player, session) {
    const keep = new Set();
    for (const s of directorSession.values()) {
        if (s.mob?.isValid) keep.add(s.mob.id);
    }
    for (const mob of getLarsenEntities(player.dimension)) {
        if (!keep.has(mob.id)) removeMob(mob);
    }
}

// --- SIEGE: моб караулит замурованного игрока ----------------------------

function runSiege(player, session, isEnclosed) {
    // Дебаунс выхода: отдельный счётчик, чтобы прыжки не считались выходом.
    if (!isEnclosed) {
        session.exitCounter = Math.min((session.exitCounter ?? 0) + 1, 3);
    } else {
        session.exitCounter = Math.max((session.exitCounter ?? 0) - 1, 0);
    }

    if (session.exitCounter >= 2) {
        // Вышел вовремя -> назад в STALK (close-approach НЕ разблокируем).
        console.log(`[larsen] игрок ${player.name}: SIEGE -> STALK (вышел вовремя)`);
        setIntent(player, session, EntityState.ACTIVE, INTENTS.STALK);
        session.pacingMode = null;
        triggerMobEvent(session.mob, "lars_chase:to_hunting");
        applyIntent(session.mob, session.intent);
    } else if (session.stateTimer >= TIMERS.BURROW_TIMEOUT) {
        // Не вышел -> WITHDRAW: моб исчезает, уходим в DORMANT-кулдаун.
        console.log(`[larsen] игрок ${player.name}: SIEGE -> WITHDRAW (таймаут ${TIMERS.BURROW_TIMEOUT})`);
        despawnMob(session);
        setIntent(player, session, EntityState.DORMANT, INTENTS.WITHDRAW);
    }
}

// --- CHASE: моб срывается и бьёт, но ограниченным бюджетом ----------------

function runChase(player, session) {
    // Моб погиб/выгрузился посреди рывка — считаем рывок завершённым.
    if (!session.mob?.isValid) {
        despawnMob(session);
        setIntent(player, session, EntityState.DORMANT, INTENTS.WITHDRAW);
        return;
    }

    // Держится на границе (медлит на кромке ванильного света ИЛИ удержан у очага) -> бюджет НЕ
    // тикает: моб ждёт сколько угодно, не уходит («загнан, но жив», §3/§5). Продавил (pushedThrough)
    // — уже идёт, бюджет тикает. Таймер пойдёт снова в тьме.
    if (session.lightHeld || session.hearthHeld) return;

    // Бюджет-часы = stateTimer (обнулён в setIntent при входе). Истёк -> ВСЕГДА
    // выход в WITHDRAW: из CHASE нельзя застрять, даже если игрок стоит на месте.
    if (session.stateTimer >= session.intent.budget) {
        console.log(`[larsen] игрок ${player.name}: CHASE -> WITHDRAW (бюджет ${session.intent.budget})`);
        despawnMob(session);
        setIntent(player, session, EntityState.DORMANT, INTENTS.WITHDRAW);
    }
    // Пока бюджет не истёк — ведёт ваниль (melee_attack reach 2 + speed_catchup),
    // скрипту тут делать нечего.
}

// --- Переходы ------------------------------------------------------------

function enterStalk(player, session, pos) {
    setIntent(player, session, EntityState.ACTIVE, INTENTS.STALK); // intent ДО spawnMob (applyIntent берёт его)
    session.pacingMode = null;
    spawnMob(player, session, pos, getStage(player));
    console.log(`[larsen] игрок ${player.name}: -> ACTIVE/STALK (спавн d=${horizontalDistance(player.location, pos).toFixed(1)}, стадия ${getStage(player)})`);
}

function enterSiege(player, session) {
    setIntent(player, session, EntityState.ACTIVE, INTENTS.SIEGE);
    triggerMobEvent(session.mob, "lars_chase:to_burrow_watch");
    session.exitCounter = 0;
    console.log(`[larsen] игрок ${player.name}: STALK -> SIEGE (закопался)`);
}

function enterChase(player, session) {
    setIntent(player, session, EntityState.ACTIVE, INTENTS.CHASE);
    triggerMobEvent(session.mob, "lars_chase:speed_catchup"); // быстрый ход (CHASE не пасётся)
    applyIntent(session.mob, session.intent);                 // RP-property (combat теперь у гейта света)
    resolveCombatGate(session);                               // применить летальность сразу (по текущему свету)
    console.log(`[larsen] игрок ${player.name}: -> CHASE (рывок, бюджет ${session.intent.budget}, свет ${session.light.playerSafe ? "безопасно" : "тьма"})`);
}

// --- Дневной режим: пассивен, выслеживает на расстоянии (не хантит) -------

function enterObserve(player, session) {
    setIntent(player, session, EntityState.ACTIVE, INTENTS.OBSERVE);
    session.pacingMode = null;
    session.daytime = true;
    triggerMobEvent(session.mob, "lars_chase:to_hunting"); // пасётся на дистанции 30-60 (state_hunting)
    applyIntent(session.mob, session.intent);              // RP-property OBSERVE
    // ХУК: здесь позже дневной планировщик будет чередовать OBSERVE <-> SABOTAGE (диверсии со средой).
    console.log(`[larsen] дневной режим -> OBSERVE (выслеживание на расстоянии)`);
}

function exitDaytime(player, session) {
    setIntent(player, session, EntityState.ACTIVE, INTENTS.STALK);
    session.pacingMode = null;
    session.daytime = false;
    triggerMobEvent(session.mob, "lars_chase:to_hunting");
    applyIntent(session.mob, session.intent);
    console.log(`[larsen] день кончился -> STALK (охота возобновлена)`);
}

/**
 * Отладочный форс входа в CHASE (кнопка debug-UI / `!larsen intent chase`).
 * Работает только по живому мобу в ACTIVE — иначе бить некому.
 * @returns {boolean} удалось ли войти в CHASE
 */
export function forceChase(player, session) {
    if (session.state !== EntityState.ACTIVE || !session.mob?.isValid) return false;
    enterChase(player, session);
    return true;
}

/**
 * Атомарная смена фазы+намерения со сбросом таймера фазы. Один чокпоинт, чтобы
 * таймер всегда мерился от начала текущего намерения (аналог старого changeState).
 * Прогоняет базовое намерение через tune по текущей стадии игрока → session.intent
 * всегда хранит ТЮНЕНУЮ КОПИЮ (см. шапку файла), а не синглтон INTENTS.X.
 */
function setIntent(player, session, state, rawIntent) {
    session.state = state;
    session.intent = tune(rawIntent, getStage(player));
    session.stateTimer = 0;
    session.combatMode = null; // новое намерение -> combat-группу пере-применит resolveCombatGate
    clearHoldState(session);   // сброс светобоязни: pushedThrough от CHASE не должен утечь в STALK и т.п.
}
