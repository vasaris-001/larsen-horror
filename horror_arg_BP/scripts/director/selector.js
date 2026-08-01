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

import { EntityState, TIMERS, SPAWN, LIGHT_RECOIL_DIST, LIGHT_RECOIL_STRENGTH } from "../config";
import { INTENTS } from "./intents";
import { updateBurrowDetection, updatePerception, getLarsenEntities } from "./worldModel";
import { computeSpawnPos } from "./spawn";
import { tune, getStage } from "./escalation";
import { updateLightContext } from "./light";
import { refreshBase } from "./base";
import { updateDecay } from "./decay";
import { tickBurn } from "./hearth";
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
 * Светобоязнь (LIGHT_SAFETY §3): свет меняет ПОВЕДЕНИЕ моба. Приоритет в тике:
 *   1. daylight (открытый день) -> дневной режим: пассивен, выслеживает (OBSERVE), не хантит.
 *   2. playerSafe && !daylight (локальный освещённый карман) -> отпрянуть в тьму и держаться на кромке.
 *   3. игрок в тьме -> вернуть охоту.
 * Гейтит именно ПОЗУ/присутствие; летальность отдельно у resolveCombatGate + combatGuard.
 */
function resolveLightBehavior(player, session) {
    const mob = session.mob;
    if (!mob?.isValid) { session.lightHeld = false; return; }
    const L = session.light;

    // 1. День -> дневной пассивный режим.
    if (L.daylight) {
        session.lightHeld = false; // enterObserve вернёт в hunting-группу (снимет state_lightheld)
        if (!session.daytime) enterObserve(player, session);
        return;
    }
    // Вышли из дня -> возобновить охоту.
    if (session.daytime) {
        exitDaytime(player, session);
    }

    // 2. Локальный освещённый карман -> кромка: отпрянуть в тьму, держаться на дистанции.
    if (L.playerSafe) {
        const dist = horizontalDistance(player.location, mob.location);
        if (dist < LIGHT_RECOIL_DIST) {
            if (!session.lightHeld) {
                triggerMobEvent(mob, "lars_chase:to_lightheld"); // снять melee_attack: нет замаха/наскока
                session.lightHeld = true;
                session.combatMode = null;
                console.log(`[larsen] кромка света: отпрянул в тьму (d=${dist.toFixed(1)})`);
            }
            pushAwayFrom(mob, player.location, LIGHT_RECOIL_STRENGTH); // импульс от света + поворот туда
        }
        // dist >= LIGHT_RECOIL_DIST: держит позицию (movement 0), ждёт на кромке.
        return;
    }

    // 3. Игрок в тьме -> если держались на кромке, вернуть охоту.
    if (session.lightHeld) {
        triggerMobEvent(mob, "lars_chase:to_hunting");
        session.lightHeld = false;
        session.combatMode = null;
        console.log(`[larsen] игрок вернулся в тьму -> охота возобновлена`);
    }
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

    // Держится на кромке света (игрок в освещённом кармане) -> бюджет НЕ тикает: моб ждёт
    // сколько угодно, не уходит («загнан, но жив», §3/§5). Таймер пойдёт снова в тьме.
    if (session.lightHeld) return;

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
}
