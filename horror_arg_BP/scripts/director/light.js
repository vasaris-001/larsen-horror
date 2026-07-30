// ==========================================
// LIGHT — сенсинг освещённости на позиции игрока (director)
// ==========================================
// Отдельный модуль под будущий рост (LIGHT_SAFETY.md §0: факелы/биомы/ночь придут как
// расширения этой петли). Сейчас — только чтение света на позиции НОГ ИГРОКА.
//
// Критично (§6.1): свет читаем там, где стоит ИГРОК, не larsen — безопасность
// определяется положением игрока. getLightLevel() уже возвращает СУММАРНЫЙ свет
// (max небесного и блочного), ровно как нужно §1 — комбинировать вручную не надо.
//
// API-оговорки (стабильный @minecraft/server): getLightLevel/getSkyLightLevel нельзя
// звать в restricted-execution mode (наш system.runInterval — не он) и они кидают
// LocationInUnloadedChunkError -> оборачиваем в try/catch с безопасным дефолтом.

import { LIGHT_THRESHOLD, DAYLIGHT_SKY_THRESHOLD } from "../config";

// Дефолт при ошибке/невыгруженном чанке: 15 = «светло/безопасно». На ошибке НЕ делаем
// моба летальным (гейт летальности читает lightAt), это консервативный выбор.
const SAFE_DEFAULT = 15;

/**
 * Блок на позиции ног сущности (клетка, в которой она стоит). Generic — годится и для
 * игрока, и для моба (у обоих есть .location/.dimension).
 * @param {Entity} entity
 * @returns {Block|undefined}
 */
function feetBlock(entity) {
    const l = entity.location;
    return entity.dimension.getBlock({
        x: Math.floor(l.x),
        y: Math.floor(l.y),
        z: Math.floor(l.z)
    });
}

/**
 * Суммарная освещённость на ногах сущности (0..15). Вход гейта летальности и светобоязни.
 * @param {Entity} entity — игрок или моб
 * @returns {number}
 */
export function lightAt(entity) {
    try {
        const b = feetBlock(entity);
        return b ? b.getLightLevel() : SAFE_DEFAULT;
    } catch (e) {
        return SAFE_DEFAULT;
    }
}

/**
 * Небесная освещённость на ногах сущности (0..15). Ночью/в пещере падает до ~0 — служит
 * дискриминатором «открытый день» против «факел-карман».
 * @param {Entity} entity
 * @returns {number}
 */
export function skyLightAt(entity) {
    try {
        const b = feetBlock(entity);
        return b ? b.getSkyLightLevel() : SAFE_DEFAULT;
    } catch (e) {
        return SAFE_DEFAULT;
    }
}

/**
 * Достаточно ли света на ногах игрока, чтобы считать позицию безопасной.
 * @param {Player} player
 * @returns {boolean}
 */
export function isSafeLight(player) {
    return lightAt(player) >= LIGHT_THRESHOLD;
}

/**
 * Обновляет СВЕТОВОЙ КОНТЕКСТ на сессии (как updatePerception для seenByPlayer). Один источник
 * правды для гейта летальности, кромки (п.1) и дневного режима (п.2). Считается каждый
 * director-тик по позиции ИГРОКА (безопасность — по нему, §6.1), плюс свет моба для кромки.
 *   playerSafe — total-свет игрока >= LIGHT_THRESHOLD (нелетально)
 *   daylight   — sky-свет игрока >= DAYLIGHT_SKY_THRESHOLD (открытый день => дневной режим)
 *   mobLit     — моб сам стоит в свету (для нюансов кромки/HUD)
 * @param {Player} player
 * @param {object} session
 * @returns {object} session.light
 */
export function updateLightContext(player, session) {
    const total = lightAt(player);
    const sky = skyLightAt(player);
    const mob = session.mob;
    session.light = {
        total,
        sky,
        playerSafe: total >= LIGHT_THRESHOLD,
        daylight: sky >= DAYLIGHT_SKY_THRESHOLD,
        mobLit: !!(mob?.isValid) && lightAt(mob) >= LIGHT_THRESHOLD
    };
    return session.light;
}

/**
 * Диагностика для HUD: суммарный и небесный свет рядом. Нужно, чтобы увидеть, падает ли
 * total ночью под открытым небом (тогда время суток встроено бесплатно) или падает только
 * sky (тогда Шагу 2 понадобится учёт времени суток).
 * @param {Player} player
 * @returns {{total:number, sky:number}}
 */
export function readLight(player) {
    try {
        const b = feetBlock(player);
        if (!b) return { total: SAFE_DEFAULT, sky: SAFE_DEFAULT };
        return { total: b.getLightLevel(), sky: b.getSkyLightLevel() };
    } catch (e) {
        return { total: SAFE_DEFAULT, sky: SAFE_DEFAULT };
    }
}
