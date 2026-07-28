// ==========================================
// ESCALATION — стадия эскалации и её влияние на намерение
// ==========================================
// Director-слой. Отвечает на «насколько моб настойчив сейчас»: стадия 1..4 растёт
// от вех (см. milestones.js), а tune() превращает базовое намерение в его версию
// «злее» по таблице. Стадия ЖИВЁТ НА ИГРОКЕ (dynamic property), не на мобе —
// сущность деспавнится/пересоздаётся, стадия обязана это пережить (ESCALATION.md §0.1).
//
// Инвариант: tune() — чистая функция-над-данными, ВСЕГДА возвращает замороженную
// КОПИЮ (синглтоны INTENTS заморожены, мутировать нельзя). Никаких if (stage===N) —
// это сигнал, что различие должно быть отдельным намерением, а не тюнингом (§7.7).

import { INTENTS } from "./intents";
import { applyIntent, writeMobStage } from "../servo/execution";

const STAGE_MIN = 1;
const STAGE_MAX = 4;
const STAGE_PROP = "lars_chase:stage";      // dynamic property игрока
const MILESTONE_PREFIX = "lars_milestone_"; // префикс флагов однократности вех

// Таблица §4: как параметры едут по стадии. Форма кривой важнее точных чисел.
//   chaseBudget    — АБСОЛЮТ длительности рывка CHASE (тиков); ст.1 = текущие 900.
//   withdrawFactor — МНОЖИТЕЛЬ к базе WITHDRAW.budget (=TIMERS.COOLDOWN, честит FAST_TIMERS);
//                    убывает → передышки скупее.
//   stalkBandMin   — АБСОЛЮТ нижней границы полосы STALK (блоков); убывает → давит ближе.
// Урон НЕ здесь (отложено): бой остаётся булевым гейтом combat_lethal=7 (§0.3).
export const STAGE_TABLE = {
    1: { chaseBudget: 900,  withdrawFactor: 1.0, stalkBandMin: 15 },
    2: { chaseBudget: 1400, withdrawFactor: 0.8, stalkBandMin: 13 },
    3: { chaseBudget: 1800, withdrawFactor: 0.6, stalkBandMin: 10 },
    4: { chaseBudget: 2400, withdrawFactor: 0.4, stalkBandMin: 7 }
};

function clampStage(stage) {
    if (!Number.isFinite(stage)) return STAGE_MIN;
    return Math.min(Math.max(Math.round(stage), STAGE_MIN), STAGE_MAX);
}

/**
 * Текущая стадия игрока (по умолчанию 1, если веха ещё не поднимала).
 * @param {Player} player
 * @returns {number} 1..4
 */
export function getStage(player) {
    return clampStage(player.getDynamicProperty(STAGE_PROP) ?? STAGE_MIN);
}

/**
 * Тюнинг намерения под стадию. Берёт объект-намерение (обычно синглтон INTENTS.X),
 * возвращает ЗАМОРОЖЕННУЮ КОПИЮ с домноженными по стадии полями. Идентичность копии
 * != синглтона, поэтому диспетчер в selector сравнивает по intent.name, не по ===.
 * @param {object} intent — базовое намерение из director/intents.js
 * @param {number} stage — 1..4
 * @returns {object} замороженная копия намерения
 */
export function tune(intent, stage) {
    const t = STAGE_TABLE[clampStage(stage)];
    const copy = { ...intent, band: { ...intent.band } };

    switch (intent.name) {
        case "STALK":
            copy.band.min = t.stalkBandMin; // пейсинг читает band.min вживую
            break;
        case "CHASE":
            copy.budget = t.chaseBudget;    // runChase читает budget напрямую
            break;
        case "WITHDRAW":
            copy.budget = Math.round(intent.budget * t.withdrawFactor); // runDormant читает budget
            break;
        // SIEGE/OBSERVE и прочие — без изменений (пока не тюнятся)
    }

    Object.freeze(copy.band);
    return Object.freeze(copy);
}

/**
 * Приёмник вехи (ESCALATION.md §2) — ЕДИНСТВЕННАЯ точка, двигающая стадию.
 * Несёт защиту от повтора сам: ловцы просто сообщают факт, не думая «первый раз или нет».
 * Трогает ТОЛЬКО player-property — живого моба обновляет вызывающий через
 * refreshLiveMobTuning (разделение: приёмник не знает про сессию/сущность).
 * @param {Player} player
 * @param {string} milestoneId
 * @returns {boolean} поднялась ли стадия (true → вызвать refreshLiveMobTuning)
 */
export function recordMilestone(player, milestoneId) {
    const flagKey = MILESTONE_PREFIX + milestoneId;
    if (player.getDynamicProperty(flagKey)) return false; // уже засчитана — защита от повтора
    player.setDynamicProperty(flagKey, true);              // взвели однократность (даже если у потолка)

    const stage = getStage(player);
    if (stage >= STAGE_MAX) return false;                 // потолок: веха «съедена», но стадия не растёт

    const newStage = stage + 1;
    player.setDynamicProperty(STAGE_PROP, newStage);
    console.log(`[larsen] веха: ${milestoneId} → stage ${stage}→${newStage}`);
    return true;
}

/**
 * Пересобирает тюнинг ЖИВОГО моба под текущую стадию игрока: то же намерение, новые
 * числа. НЕ меняет какое намерение (это решает selector) и НЕ трогает stateTimer.
 * Пейсинг подхватит новый band.min сам на ближайшем тике — здесь только гейт боя
 * (не изменился) + запись стадии в RP-property.
 * @param {Player} player
 * @param {object} session
 */
export function refreshLiveMobTuning(player, session) {
    if (!session?.mob?.isValid) return;

    const stage = getStage(player);
    const raw = INTENTS[session.intent.name]; // тюненую копию отображаем обратно на синглтон
    if (!raw) return;

    session.intent = tune(raw, stage);
    applyIntent(session.mob, session.intent);
    writeMobStage(session.mob, stage);
}
