// ==========================================
// BASE — якорь базы: ИСТОЧНИК ИСТИНЫ (BASE_ANCHOR.md)
// ==========================================
// Director-лист (тянет только config). Владеет ЕДИНСТВЕННЫМ местом истины базы:
// одной сериализованной записью на dynamic property игрока (BASE_ANCHOR §0/§3).
//
// Принцип (§0): истина базы живёт на ИГРОКЕ, блок-маркер (кровать) — лишь её проекция.
// Это зеркало инварианта «идентичность моба живёт в игроке, не в сущности»: griefing
// блока, выгрузка чанка, баг рендера не должны ломать базу — истина неуязвима к капризам мира.
//
// Хранение (§3): ОДНА JSON-запись в одном проперти, не пять параллельных проперти —
// иначе рассинхрон полей (позицию обновили, exists забыли). Читается/пишется целиком.

import { BASE, HEARTH } from "../config";

// Одно проперти на всю запись. Форма записи (§1):
//   { exists, pos:{x,y,z}, dimensionId, radius, integrity }
const BASE_PROP = "lars_chase:base";

/**
 * Читает запись базы игрока. Единственный геттер (§3).
 * @param {Player} player
 * @returns {object|null} запись базы, либо null если базы нет (проперти пусто ИЛИ exists=false).
 *   null — сигнал «базы нет»: каждый потребитель проверяет его ПЕРВЫМ (§1, ловушка #2),
 *   чтобы не работать по мусорным координатам (0,0,0).
 */
export function getBase(player) {
    const raw = player.getDynamicProperty(BASE_PROP);
    if (typeof raw !== "string") return null;
    try {
        const rec = JSON.parse(raw);
        return rec?.exists ? rec : null;
    } catch (e) {
        return null; // битая запись = базы нет (не роняем тик)
    }
}

/**
 * Пишет запись базы целиком (§3 — поля не разъезжаются). Единственный сеттер.
 * @param {Player} player
 * @param {object} rec — полная запись базы.
 */
export function setBase(player, rec) {
    player.setDynamicProperty(BASE_PROP, JSON.stringify(rec));
}

/**
 * Привязка/перенос базы к точке (§2). И установка, и перенос — ОДНА запись: берём текущую
 * (или дефолт), перезаписываем pos/dimensionId/exists, СОХРАНЯЯ radius/integrity («той же
 * записи», §2). Вторая база не создаётся — якорь один.
 * @param {Player} player
 * @param {{x:number,y:number,z:number}} pos — точка привязки (позиция блока-маркера).
 * @param {string} dimensionId — измерение маркера (§1: база и larsen могут быть в разных мирах).
 */
export function bindBase(player, pos, dimensionId) {
    const prev = getBase(player);
    const rec = {
        exists: true,
        pos: { x: pos.x, y: pos.y, z: pos.z },
        dimensionId,
        radius: prev?.radius ?? BASE.DEFAULT_RADIUS,
        integrity: prev?.integrity ?? BASE.DEFAULT_INTEGRITY,
        fuel: HEARTH.FUEL_MAX // §5: привязка зажигает полный бак очага (свежезажжённый дом)
    };
    setBase(player, rec);
    return rec;
}

/**
 * Ставит уровень топлива очага (clamp 0..FUEL_MAX) в запись базы. Read-modify-write целиком.
 * Базы нет -> no-op (fuel — свойство базы). Используют горение (hearth.tickBurn) и debug-дозаправка.
 * @param {Player} player
 * @param {number} value
 */
export function setFuel(player, value) {
    const rec = getBase(player);
    if (!rec) return;
    rec.fuel = Math.max(0, Math.min(HEARTH.FUEL_MAX, value));
    setBase(player, rec);
}

/**
 * Дозаправка очага до полного бака (§5: пока debug-действие, не игровое).
 * @param {Player} player
 */
export function refuel(player) {
    setFuel(player, HEARTH.FUEL_MAX);
}

/**
 * Стирает запись базы (debug/ретест). В игре кровать сносится БЕЗ вызова этого — блок лишь
 * проекция (§5), его потеря базу не убивает. Единственные легитимные «clear» — перенос или debug.
 * @param {Player} player
 */
export function clearBase(player) {
    player.setDynamicProperty(BASE_PROP, undefined);
}

/**
 * Мост в сессию: кладёт актуальную запись в session.base каждый director-тик (как session.light).
 * Так servo (pacing) читает базу из сессии, не импортя director-слой. Зовётся из selector.
 * @param {Player} player
 * @param {object} session
 */
export function refreshBase(player, session) {
    session.base = getBase(player);
}
