import { world, system } from "@minecraft/server";
import { initDebug } from "./debugUtils";
import { MAIN_TICK_UPDATE } from "./config";
import { directorSession, createSession } from "./session";
import { runSelector } from "./director/selector";
import "./servo/pacing.js"; // side-effect: регистрирует интервал пейсинга (servo)
import "./director/milestones.js"; // side-effect: регистрирует ловцы вех (эскалация)
import "./director/combatGuard.js"; // side-effect: свет гасит урон larsen (перехват entityHurt)
import "./director/baseMarker.js"; // side-effect: кровать-маркер пишет запись базы (BASE_ANCHOR)

// main.js — только проводка: подписки, тик-луп, аудио. Все решения — в selector.js.

// Регистрация сессии на спавн игрока (идемпотентно).
world.afterEvents.playerSpawn.subscribe((e) => {
    createSession(e.player);
});

// MAIN GAME LOOP — раз в секунду
system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        const session = directorSession.get(player.id);
        if (!session) continue;

        session.stateTimer += MAIN_TICK_UPDATE;

        // Параллельно FSM: звуковое давление и ambient-звуки. Решения (когда и с
        // какими volume/pitch) принимает audioContext, playSound зовём здесь.
        session.audioContext.update(player, session.mob, session.intent);

        const fsCue = session.audioContext.footstepCue();
        if (fsCue && session.mob?.isValid) {
            // Направленный звук от позиции моба — слышат все игроки рядом
            player.dimension.playSound("lars_chase.footsteps_distant", session.mob.location, fsCue);
        }
        const whCue = session.audioContext.whisperCue();
        if (whCue) {
            // Шёпот «в голове» — только этому игроку, без позиции
            player.playSound("lars_chase.whisper_ambient", whCue);
        }

        // Директор: сенсинг мира + переходы фазы/намерения.
        runSelector(player, session);
    }
}, MAIN_TICK_UPDATE);

initDebug(directorSession); // DEBUG MODE INITIALIZATION
