// ==========================================
// SESSION — состояние сессии Директора + персистентность
// ==========================================
// Владеет Map<playerId, session> и формой объекта сессии. Персист — только то,
// что переживает перезаход: close_approach (прогрессия). Живая ссылка на моба
// (session.mob) не персистится, поэтому после релоада всегда стартуем DORMANT.

import { EntityState } from "./config";
import { AudioPressureContext } from "./audioPressure";
import { INTENTS } from "./director/intents";

/**
 * In-Memory хранилище сессий: playerId -> session. Один экземпляр на аддон.
 */
export const directorSession = new Map();

// Безопасный дефолт светового контекста до первого замера (светло => нелетально, не день).
const SAFE_LIGHT = { total: 15, sky: 15, playerSafe: true, daylight: false, mobLit: false };

/**
 * Идемпотентно создаёт (или возвращает существующую) сессию игрока.
 * @param {Player} player
 * @returns {object} объект сессии
 */
export function createSession(player) {
    const existing = directorSession.get(player.id);
    if (existing) return existing;

    //заделка на будущее: подобные флаги переключаются в зависимости от стадии эволюции моба.
    //в данном случае — флаг возможности моба подойти вплотную (скример / кража предмета).
    const closeApproachUnlocked = player.getDynamicProperty("close_approach_unlocked") ?? false;

    const session = {
        state: EntityState.DORMANT, // моба ещё нет — стартуем в спячке (ждём спавна)
        intent: INTENTS.STALK,      // намерение по умолчанию (селектор выдаст своё)
        mob: null,                  // Живая ссылка на Entity заспавненного моба (не id!)
        stateTimer: 0,              // Счётчик текущей фазы/намерения (в тиках)
        burrowCounter: 0,           // Дебаунс закапывания (worldModel)
        exitCounter: 0,             // Дебаунс выхода из норы (в SIEGE)
        retiring: false,            // Бесшовный цикл: игрок оторвался, ждём слепой зоны для смены декораций
        light: SAFE_LIGHT,          // Световой контекст {total,sky,playerSafe,daylight,mobLit}; считается каждый тик
        lightHeld: false,           // §1: моб медлит на кромке ванильного света (телеграф отсрочки)
        pushedThrough: false,       // §1: телеграф истёк — моб продавил свет и идёт сквозь (не держит кромку)
        lightHoldTimer: 0,          // §1: накопленный телеграф на кромке (тиков) до продавливания
        hearthHeld: false,          // §4: моб удержан у горящего очага (истинная граница, не продавливает)
        zone: null,                 // Гистерезис: committed световая зона (day/hearth/light/dark); null = ещё не считали
        zonePending: null,          // сырая зона-кандидат, копящая устойчивость
        zoneCounter: 0,             // сколько оценок подряд держится zonePending (порог SAFE_ZONE_HYSTERESIS)
        daytime: false,             // П.2: дневной режим (пассивен, OBSERVE) вместо охоты
        combatMode: null,           // Текущая combat-группа: true=lethal, false=disabled, null=не выставлена
        base: null,                 // Якорь базы (запись getBase или null); обновляется каждый тик (refreshBase)
        decay: 0,                   // §4 стаб деградации: +1 за MC-день при наличии базы (виден в HUD)
        lastDay: null,              // Последний засчитанный world.getDay() (граница дня для decay)
        closeApproachUnlocked,
        lastPosition: player.location,
        audioContext: new AudioPressureContext() // "звуковое давление", тикает параллельно FSM
    };

    directorSession.set(player.id, session);
    return session;
}

/**
 * Сброс сессии в спячку (для отладочного «clear» и т.п.). Живого моба надо
 * убрать до вызова — здесь только обнуляются поля FSM.
 * @param {object} session
 */
export function resetToDormant(session) {
    session.state = EntityState.DORMANT;
    session.intent = INTENTS.STALK;
    session.mob = null;
    session.stateTimer = 0;
    session.burrowCounter = 0;
    session.exitCounter = 0;
    session.retiring = false;
    session.light = SAFE_LIGHT;
    session.lightHeld = false;
    session.pushedThrough = false;
    session.lightHoldTimer = 0;
    session.hearthHeld = false;
    session.zone = null;
    session.zonePending = null;
    session.zoneCounter = 0;
    session.daytime = false;
    session.combatMode = null;
    session.pacingMode = null;
}
