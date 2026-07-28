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
    session.pacingMode = null;
}
