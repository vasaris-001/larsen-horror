import { world, system } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { DEBUG_MODE, DEBUG_TICK_UPDATE, HEARTH } from "./config";
import { resetToDormant } from "./session";
import { forceChase } from "./director/selector";
import { pushAwayFrom } from "./servo/execution";
import { getStage, refreshLiveMobTuning } from "./director/escalation";
import { getLarsenEntities } from "./director/worldModel";
import { clearBase, refuel } from "./director/base";
import { fuelPercent, fuelMinutes } from "./director/hearth";

const DEBAG_ITEM = "minecraft:stick";

const DEBAG_COMMANDS = {
    CLEAR: 0,
    CHASE: 1,
    REPEL: 2,
    STAGE: 3,
    HUD: 4,
    CLEARBASE: 5,
    REFUEL: 6
};

// Live-HUD (actionbar) для теста: обновляем часто, иначе текст гаснет. Тумблер session._hud.
const HUD_INTERVAL = 10; // тиков (2×/сек)

// Форс-стадии минуя честные вехи (§8.4): телепорт в любую точку дуги для проверки.
const STAGE_MAX = 4;
// Флаги вех, которые debug-clear сбрасывает (чтобы эскалацию можно было пере-тестить).
const MILESTONE_FLAGS = ["lars_milestone_nether_first"];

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
    // 1. Дамп состояний каждые 10 секунд (по онлайн-игрокам — нужен player для getStage)
    system.runInterval(() => {
        for (const player of world.getAllPlayers()) {
            const session = sessionsRef.get(player.id);
            if (!session) continue;
            console.log(`[larsen] state=${session.state} intent=${session.intent?.name} stage=${getStage(player)} bandMin=${session.intent?.band?.min} budget=${session.intent?.budget} seen=${session.seenByPlayer} dot=${session.viewDot?.toFixed(2)} retiring=${session.retiring} larsen=${getLarsenEntities(player.dimension).length} timer=${session.stateTimer} mobValid=${!!(session.mob?.isValid)}`);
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

    // 4. Live-HUD: пока session._hud включён — рисуем чистый расклад на actionbar.
    system.runInterval(() => {
        for (const player of world.getAllPlayers()) {
            const session = sessionsRef.get(player.id);
            if (!session?._hud) continue;
            player.onScreenDisplay.setActionBar(buildHud(player, session));
        }
    }, HUD_INTERVAL);
}

/**
 * Чистый live-расклад для actionbar-HUD (тест света): свет крупно + компактное состояние.
 */
function buildHud(player, session) {
    const L = session.light;
    const dot = session.viewDot?.toFixed(2) ?? "—";
    const safe = L.playerSafe ? "§aбезоп.§r" : "§cтьма§r";
    const combat = session.combatMode === true ? "§cLETHAL§r"
                 : session.combatMode === false ? "§adisabled§r"
                 : "§7—§r";
    const mode = session.daytime ? "§bдень(OBSERVE)"
               : session.hearthHeld ? "§aочаг"
               : session.pushedThrough ? "§eсквозь"
               : session.lightHeld ? "§dкромка"
               : "§cохота";
    const B = session.base;
    const baseStr = B
        ? `§6база§r (${B.pos.x},${B.pos.y},${B.pos.z}) ${B.dimensionId.replace("minecraft:", "")} r=${B.radius} · §6fuel=${fuelPercent(B)}% (~${fuelMinutes(B)}м)`
        : `§6база§r §7none§r`;
    return (
        `§eсвет§r  light=§a${L.total}§r  sky=§b${L.sky}§r  ${safe}  day=${L.daylight ? "§eда§r" : "нет"}  combat=${combat}\n` +
        `§7${session.state}/${session.intent?.name} · st${getStage(player)} · режим=${mode}§7 · held=${session.lightHeld} · ` +
        `seen=${session.seenByPlayer ? "§cда§7" : "нет"} dot=${dot} · retiring=${session.retiring} · larsen=${getLarsenEntities(player.dimension).length}\n` +
        `${baseStr}§7 · decay=${session.decay}`
    );
}

function openDebagUI(player) {
    const form = new ActionFormData()
        .title("entity ui debagger")
        .body("options:")
        .button("!clear")
        .button("!chase")
        .button("!repel")
        .button("!stage+")
        .button("!hud")
        .button("!clearbase")
        .button("!refuel");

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

            player.sendMessage("§c[Director Dev] Удаление моба и сброс (+ стадия→1, вехи сброшены)...");
            if (session.mob && session.mob.isValid) session.mob.remove();
            resetToDormant(session); // сброс в спячку: селектор заспавнит заново
            // Debug-only: сбрасываем стадию и флаги вех, чтобы эскалацию можно было
            // пере-тестить. В реальной игре стадия монотонна (§0.2) — трогаем ТОЛЬКО тут.
            player.setDynamicProperty("lars_chase:stage", 1);
            for (const flag of MILESTONE_FLAGS) player.setDynamicProperty(flag, undefined);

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

        case DEBAG_COMMANDS.STAGE:

            // Форс стадии минуя вехи (§8.4): +1 до потолка, живой моб пере-тюнится сразу.
            {
                const next = Math.min(getStage(player) + 1, STAGE_MAX);
                player.setDynamicProperty("lars_chase:stage", next);
                if (session.mob?.isValid) refreshLiveMobTuning(player, session);
                player.sendMessage(`§d[Director Dev] стадия -> ${next}${next >= STAGE_MAX ? " (потолок)" : ""}. Смотри дамп: bandMin/budget едут по таблице.`);
            }

            break;

        case DEBAG_COMMANDS.HUD:

            // Тумблер live-HUD (actionbar). Рисуется в отдельном интервале (см. п.4).
            session._hud = !session._hud;
            if (!session._hud) player.onScreenDisplay.setActionBar(""); // погасить сразу
            player.sendMessage(`§a[Director Dev] HUD ${session._hud ? "ON" : "OFF"} — свет/состояние на экране в реальном времени.`);

            break;

        case DEBAG_COMMANDS.CLEARBASE:

            // Сброс якоря базы (§5): в игре слом кровати базу НЕ стирает (блок — проекция),
            // поэтому «нет базы» проверяется ТОЛЬКО отсюда. Заодно обнуляем стаб деградации.
            clearBase(player);
            session.base = null;
            session.decay = 0;
            session.lastDay = null;
            player.sendMessage("§6[Director Dev] База стёрта (запись + decay сброшены). Смотри HUD: base:none.");

            break;

        case DEBAG_COMMANDS.REFUEL:

            // §5: дозаправка очага до полного бака (пока debug-действие, не игровое). Базы нет -> no-op.
            if (!session.base?.exists) {
                player.sendMessage("§e[Director Dev] refuel недоступен: базы нет (привяжи кровать).");
                break;
            }
            refuel(player);
            session.base.fuel = HEARTH.FUEL_MAX; // отразить сразу в session-копии (HUD/граница), персист сделал refuel
            player.sendMessage("§6[Director Dev] Очаг дозаправлен до полного бака. Смотри HUD: fuel=100%.");

            break;
    }

}
