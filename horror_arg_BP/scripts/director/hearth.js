// ==========================================
// HEARTH — очаг: поддерживаемый свет базы (HEARTH.md)
// ==========================================
// Director-лист (base + geometry + config). Второй ярус света: очаг — ЕДИНСТВЕННАЯ настоящая
// граница (в отличие от ванильного света-отсрочки), держит larsen на RECOIL_DIST от точки базы,
// пока горит топливо. Топливо — поле записи базы (fuel), не отдельная сущность (§2).
//
// Здесь ЧИСТАЯ логика петли: горение (тает fuel) и предикат защиты. Толчок larsen'а (pushAwayFrom)
// и решение о позе — в selector (там живут решения и есть доступ к servo).

import { HEARTH } from "../config";
import { horizontalDistance } from "../geometry";
import { setBase } from "./base";

/**
 * Петля горения (§3): каждый director-тик тает топливо очага, пока база есть и fuel > 0.
 * Мутирует session.base.fuel (чтобы HUD/граница видели новое значение в этот же тик) и персистит
 * запись. Расход — HEARTH.BURN_PER_SEC (масштаб ночи). Нет базы / бак пуст -> no-op (не пишем).
 * @param {Player} player
 * @param {object} session
 */
export function tickBurn(player, session) {
    const b = session.base;
    if (!b?.exists || b.fuel <= 0) return;
    b.fuel = Math.max(0, b.fuel - HEARTH.BURN_PER_SEC);
    setBase(player, b); // персист мутированной записи (fuel живёт на игроке)
}

/**
 * Предикат защиты очагом (§4): игрок «у очага» и топливо горит. Пока true — larsen НЕ продавливает
 * (истинная граница). base.dimensionId сверяем — очаг и larsen могут быть в разных измерениях (§1 якоря).
 * @param {Player} player
 * @param {object} session
 * @returns {boolean}
 */
export function isHearthProtected(player, session) {
    const b = session.base;
    if (!b?.exists || b.fuel <= 0) return false;
    if (b.dimensionId !== player.dimension.id) return false;
    return horizontalDistance(player.location, b.pos) <= HEARTH.RADIUS;
}

/** Процент топлива для HUD (§6). */
export function fuelPercent(base) {
    return Math.round((base.fuel / HEARTH.FUEL_MAX) * 100);
}

/** Грубая оценка «на сколько минут хватит» при текущем расходе (§6) — на этом игрок строит ставку сна. */
export function fuelMinutes(base) {
    return (base.fuel / HEARTH.BURN_PER_SEC / 60).toFixed(1);
}
