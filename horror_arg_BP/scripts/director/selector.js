// ==========================================
// SELECTOR — единственное место, где принимаются решения
// ==========================================
// Director-слой. Читает факты из worldModel, сравнивает с таймерами/намерением
// и выполняет переходы, дёргая действия из execution (servo). Макро-фаза здесь
// только DORMANT/ACTIVE; что делает живой моб — задаёт session.intent.
//
// Отображение старого FSM на новую модель:
//   SPAWN_PENDING -> DORMANT (intent != WITHDRAW)      ждём стартового спавна
//   HUNTING       -> ACTIVE  + STALK
//   BURROW_WATCH  -> ACTIVE  + SIEGE
//   COOLDOWN      -> DORMANT (intent == WITHDRAW)       моб убран, кулдаун до респавна

import { EntityState, TIMERS, LEASH_MAX } from "../config";
import { INTENTS } from "./intents";
import { updateBurrowDetection, computeSpawnPos, updatePerception } from "./worldModel";
import {
    spawnMob, repositionMob, despawnMob, triggerMobEvent, applyIntent
} from "../servo/execution";
import { horizontalDistance } from "../directorState";

/**
 * Один тик Директора для одного игрока. Вызывается из главного цикла main.js.
 */
export function runSelector(player, session) {
    const isEnclosed = updateBurrowDetection(player, session);
    updatePerception(player, session); // foundation-сенс «игрок видит моба» (пока только для debug)

    if (session.state === EntityState.DORMANT) {
        runDormant(player, session);
        return;
    }

    // ACTIVE — за поведение отвечает намерение.
    runActiveIntent(player, session, isEnclosed);
}

// --- DORMANT: моба нет, ждём спавна --------------------------------------

function runDormant(player, session) {
    // Два вида ожидания: стартовое и пост-SIEGE кулдаун (intent == WITHDRAW).
    const withdrawing = session.intent === INTENTS.WITHDRAW;
    const wait = withdrawing ? TIMERS.COOLDOWN : TIMERS.SPAWN_PENDING;

    if (session.stateTimer < wait) return;

    if (withdrawing) {
        // Разблокировка close-approach — только после полноценного кулдауна.
        session.closeApproachUnlocked = true;
        player.setDynamicProperty("close_approach_unlocked", true);
        console.log(`[larsen] WITHDRAW истёк -> разблокирована close-approach, респавн в STALK`);
    }

    const pos = computeSpawnPos(player);
    if (!pos) return; // земля не найдена — пробуем на следующем тике

    enterStalk(player, session, pos);
}

// --- ACTIVE: диспетчер по намерению --------------------------------------

function runActiveIntent(player, session, isEnclosed) {
    if (session.intent === INTENTS.STALK) {
        ensureMobPresence(player, session); // backstop перманентности — только в STALK
        if (isEnclosed) enterSiege(player, session);
        // Вход STALK -> CHASE пока только через debug-форс (forceChase). Реальный
        // триггер (LOS/шум) — отдельный шаг.
    } else if (session.intent === INTENTS.SIEGE) {
        runSiege(player, session, isEnclosed);
    } else if (session.intent === INTENTS.CHASE) {
        runChase(player, session);
    }
}

/**
 * Страховка перманентности (бывший Director backstop в HUNTING): ваниль держит
 * цель только в follow_range — если моб исчез или отстал за поводок, возвращаем.
 */
function ensureMobPresence(player, session) {
    if (!session.mob?.isValid) {
        const pos = computeSpawnPos(player);
        if (pos) spawnMob(player, session, pos); // моб умер/выгрузился — заспавнить заново
        return;
    }
    if (horizontalDistance(player.location, session.mob.location) > LEASH_MAX) {
        const pos = computeSpawnPos(player);
        if (pos) repositionMob(session, pos); // отстал — подтянуть, ваниль пере-захватит цель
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
        setIntent(session, EntityState.ACTIVE, INTENTS.STALK);
        session.pacingMode = null;
        triggerMobEvent(session.mob, "lars_chase:to_hunting");
        applyIntent(session.mob, session.intent);
    } else if (session.stateTimer >= TIMERS.BURROW_TIMEOUT) {
        // Не вышел -> WITHDRAW: моб исчезает, уходим в DORMANT-кулдаун.
        console.log(`[larsen] игрок ${player.name}: SIEGE -> WITHDRAW (таймаут ${TIMERS.BURROW_TIMEOUT})`);
        despawnMob(session);
        setIntent(session, EntityState.DORMANT, INTENTS.WITHDRAW);
    }
}

// --- CHASE: моб срывается и бьёт, но ограниченным бюджетом ----------------

function runChase(player, session) {
    // Моб погиб/выгрузился посреди рывка — считаем рывок завершённым.
    if (!session.mob?.isValid) {
        despawnMob(session);
        setIntent(session, EntityState.DORMANT, INTENTS.WITHDRAW);
        return;
    }

    // Бюджет-часы = stateTimer (обнулён в setIntent при входе). Истёк -> ВСЕГДА
    // выход в WITHDRAW: из CHASE нельзя застрять, даже если игрок стоит на месте.
    if (session.stateTimer >= session.intent.budget) {
        console.log(`[larsen] игрок ${player.name}: CHASE -> WITHDRAW (бюджет ${session.intent.budget})`);
        despawnMob(session);
        setIntent(session, EntityState.DORMANT, INTENTS.WITHDRAW);
    }
    // Пока бюджет не истёк — ведёт ваниль (melee_attack reach 2 + speed_catchup),
    // скрипту тут делать нечего.
}

// --- Переходы ------------------------------------------------------------

function enterStalk(player, session, pos) {
    setIntent(session, EntityState.ACTIVE, INTENTS.STALK); // intent ДО spawnMob (applyIntent берёт его)
    session.pacingMode = null;
    spawnMob(player, session, pos);
    console.log(`[larsen] игрок ${player.name}: -> ACTIVE/STALK (спавн)`);
}

function enterSiege(player, session) {
    setIntent(session, EntityState.ACTIVE, INTENTS.SIEGE);
    triggerMobEvent(session.mob, "lars_chase:to_burrow_watch");
    session.exitCounter = 0;
    console.log(`[larsen] игрок ${player.name}: STALK -> SIEGE (закопался)`);
}

function enterChase(player, session) {
    setIntent(session, EntityState.ACTIVE, INTENTS.CHASE);
    triggerMobEvent(session.mob, "lars_chase:speed_catchup"); // быстрый ход (CHASE не пасётся)
    applyIntent(session.mob, session.intent);                 // гейт боя -> combat_lethal (damage 7)
    console.log(`[larsen] игрок ${player.name}: -> CHASE (рывок, бюджет ${session.intent.budget})`);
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
 */
function setIntent(session, state, intent) {
    session.state = state;
    session.intent = intent;
    session.stateTimer = 0;
}
