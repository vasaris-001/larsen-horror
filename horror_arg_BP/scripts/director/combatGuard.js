// ==========================================
// COMBAT GUARD — свет гасит урон larsen (надёжный перехват)
// ==========================================
// Director-слой, side-effect модуль (подписка на afterEvents.entityHurt).
//
// ПОЧЕМУ СКРИПТ, А НЕ ТОЛЬКО КОМПОНЕНТЫ: свап minecraft:attack (damage 7 -> 0) через
// component_groups на ЖИВОМ melee_attack Bedrock применяет ненадёжно (combat_lethal
// «залипает», обратный свап в combat_disabled на лету не подхватывается — подтверждено
// тестом и Bedrock Wiki). Снять сам melee_attack нельзя — умрёт преследование (§7.1).
// Поэтому летальность в свету гасим здесь: перехватываем урон ОТ larsen и возвращаем его,
// если игрок в свету. Мгновенно (на самом ударе) и без зависимости от компонентного свапа.
//
// Компонентный гейт (resolveCombatGate) НЕ трогаем — он корректно выставляет намерение и
// работает там, где движок применяет; этот перехват — гарантия поверх него.

import { world } from "@minecraft/server";
import { isSafeLight } from "./light";

const LARSEN_ID = "lars_chase:larsen";

world.afterEvents.entityHurt.subscribe((ev) => {
    const player = ev.hurtEntity;
    if (player?.typeId !== "minecraft:player") return;                 // бьют не игрока — не наше дело
    if (ev.damageSource?.damagingEntity?.typeId !== LARSEN_ID) return; // источник не larsen — пропускаем
    if (!isSafeLight(player)) return;                                  // в темноте урон проходит как есть

    // Свет = безопасность: возвращаем отнятое. larsen «бьёт», но не ранит («загнан, но жив», §3/§5).
    try {
        const hc = player.getComponent("minecraft:health");
        if (!hc) return;
        const max = hc.effectiveMax ?? 20;
        hc.setCurrentValue(Math.min(max, hc.currentValue + ev.damage));
    } catch (e) {}
});
