// ==========================================
// MILESTONES — ловцы вех (источник эскалации)
// ==========================================
// Director-слой, side-effect модуль (импортируется ради регистрации подписок).
// НЕ «умный детектор», а набор дешёвых ловцов + один общий приёмник: любой ловец
// на пойманной вехе зовёт recordMilestone (ESCALATION.md §1). Защита от повтора
// живёт в приёмнике, не здесь — ловец просто сообщает факт.
//
// Живого моба после поднятия стадии подтягивает refreshLiveMobTuning; если моба
// нет — стадия применится при следующем спавне (selector.setIntent читает стадию).

import { world } from "@minecraft/server";
import { directorSession } from "../session";
import { recordMilestone, refreshLiveMobTuning } from "./escalation";

/**
 * Общий хвост ловца: зовём приёмник, и если стадия реально поднялась — обновляем
 * живого моба. Сессии может не быть (игрок без сессии) — тогда просто пропускаем refresh.
 */
function fireMilestone(player, milestoneId) {
    if (!recordMilestone(player, milestoneId)) return; // уже засчитана / потолок — ничего
    const session = directorSession.get(player.id);
    if (session) refreshLiveMobTuning(player, session);
}

// --- Ловец 1: первый вход в Nether (событийная веха) ---------------------
// playerDimensionChange бьёт при КАЖДОМ входе — однократность держит recordMilestone
// (флаг lars_milestone_nether_first), не этот ловец (ловушка §7.1).
world.afterEvents.playerDimensionChange.subscribe((ev) => {
    if (ev.toDimension?.id === "minecraft:nether") {
        fireMilestone(ev.player, "nether_first");
    }
});
