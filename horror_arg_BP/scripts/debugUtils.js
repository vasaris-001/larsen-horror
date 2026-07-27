import { world, system } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { DEBUG_MODE, DEBUG_TICK_UPDATE } from "./config";
import { resetToDormant } from "./session";
import { forceChase } from "./director/selector";
import { pushAwayFrom } from "./servo/execution";

const DEBAG_ITEM = "minecraft:stick";

const DEBAG_COMMANDS = {
    CLEAR: 0,
    CHASE: 1,
    REPEL: 2
};

// Зонд отхода (Шаг 6): пока session._repelProbe включён — толкаем моба прочь
// каждые REPEL_PROBE_INTERVAL тиков силой REPEL_PROBE_STRENGTH.
const REPEL_PROBE_INTERVAL = 5;
const REPEL_PROBE_STRENGTH = 0.5;

// Локальная ссылка на сессии, которую мы получим при старте
let sessionsRef = null; 

/**
 * 
 * @param {Object} directorSession 
 * @returns 
 */
export function initDebug(directorSession) {
    if (!DEBUG_MODE) return; // Если выключено, код ниже даже не выполнится
    
    sessionsRef = directorSession;
    activateDebugListeners();
}

function activateDebugListeners() {
    // 1. Дамп состояний каждые 10 секунд
    system.runInterval(() => {
        for (const [playerId, session] of sessionsRef.entries()) {
            console.log(`[larsen] state=${session.state} intent=${session.intent?.name} seen=${session.seenByPlayer} dot=${session.viewDot?.toFixed(2)} timer=${session.stateTimer} mobValid=${!!(session.mob?.isValid)}`);
        }
    }, DEBUG_TICK_UPDATE);

    // 2. Подписка на палочку
    world.afterEvents.itemUse.subscribe(ev => {
        if (ev.itemStack?.typeId === DEBAG_ITEM) {
            openDebagUI(ev.source);
        }
    });

    // 3. Зонд отхода: пока флаг включён — непрерывно толкаем моба прочь от игрока.
    system.runInterval(() => {
        for (const player of world.getAllPlayers()) {
            const session = sessionsRef.get(player.id);
            if (!session?._repelProbe) continue;
            if (!session.mob?.isValid) continue;
            pushAwayFrom(session.mob, player.location, REPEL_PROBE_STRENGTH);
        }
    }, REPEL_PROBE_INTERVAL);
}

function openDebagUI(player) {
    const form = new ActionFormData()
        .title("entity ui debagger")
        .body("options:")
        .button("!clear")
        .button("!chase")
        .button("!repel");

    form.show(player).then(response => {
        if (response.canceled || response.selection === undefined) return;
        
        try {
            _handleInput(player, response.selection);
        } catch (e) {
            console.warn(`Error from ui modal form: ${e}`);
        }
    });
}

function _handleInput(player, btn) {
    const session = sessionsRef.get(player.id);
    if (!session) {
        player.sendMessage("§c[Director Dev] Ошибка: Сессия не найдена.");
        return;
    }

    switch (btn) {
        case DEBAG_COMMANDS.CLEAR:

            player.sendMessage("§c[Director Dev] Удаление моба и сброс...");
            if (session.mob && session.mob.isValid) session.mob.remove();
            resetToDormant(session); // сброс в спячку: селектор заспавнит заново

            break;

        case DEBAG_COMMANDS.CHASE:

            if (forceChase(player, session)) {
                player.sendMessage("§c[Director Dev] Форс CHASE — моб пошёл в рывок.");
            } else {
                player.sendMessage("§e[Director Dev] CHASE недоступен: нет живого моба (ACTIVE).");
            }

            break;

        case DEBAG_COMMANDS.REPEL:

            // ЗОНД Шага 6: тумблер непрерывного отхода через applyImpulse (см. п.3
            // в activateDebugListeners). Толкает моба прочь от игрока каждые N тиков.
            if (!session.mob || !session.mob.isValid) {
                player.sendMessage("§e[Director Dev] repel недоступен: нет живого моба.");
                break;
            }
            session._repelProbe = !session._repelProbe;
            player.sendMessage(`§b[Director Dev] repel-impulse ${session._repelProbe ? "ON" : "OFF"} — смотри: отходит плавно / floaty / навигация перебарывает?`);

            break;
    }

}
