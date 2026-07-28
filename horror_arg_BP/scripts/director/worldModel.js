// ==========================================
// WORLD MODEL — сенсинг мира для Директора
// ==========================================
// Director-слой. Отвечает на вопросы «что вокруг игрока»: замурован ли он,
// где твёрдая земля для спавна. Никаких решений о поведении — только факты,
// которые читает selector.js.
//
// TODO (миграция): сюда же позже переедут шум, база игрока, LOS.

const GROUND_SCAN_RADIUS = 16;

// Перцепция: половина угла обзора игрока (град). 50 -> конус ~100°. Тюним по readout.
const VIEW_HALF_FOV_DEG = 60;
// Целимся в торс моба (~1.5 над ногами), а не в ступни — честнее для «смотрит на него».
// Экспортируется: spawn.js меряет FOV до торса кандидата той же высотой.
export const MOB_AIM_HEIGHT = 1.5;

/**
 * Мгновенная проверка окружения по блокам вокруг игрока (Enclosure Check).
 * Блок над головой + 4 по сторонам на уровне ног. >= 4 твёрдых → true.
 */
export function checkEnclosure(player) {
    const loc = player.location;
    const dimension = player.dimension;

    const px = Math.floor(loc.x);
    const py = Math.floor(loc.y);
    const pz = Math.floor(loc.z);

    const pointsToTest = [
        { x: px, y: py + 3, z: pz }, // над головой
        { x: px + 1, y: py, z: pz },     // Справа
        { x: px - 1, y: py, z: pz },     // Слева
        { x: px, y: py, z: pz + 1 },     // Спереди
        { x: px, y: py, z: pz - 1 }      // Сзади
    ];

    let solidCount = 0;
    for (const point of pointsToTest) {
        try {
            const block = dimension.getBlock(point);
            if (block && !block.isAir && !block.isLiquid) {
                solidCount++;
            }
        } catch (e) {
            // Непрогруженный чанк — считаем за воздух, чтобы не абьюзить
        }
    }

    return solidCount >= 4;
}

/**
 * Дебаунс закапывания (раз в тик Директора). Обновляет session.burrowCounter
 * и возвращает устойчивый флаг isEnclosed (продержалось >= 3 проверок).
 */
export function updateBurrowDetection(player, session) {
    const isEnclosedNow = checkEnclosure(player);

    if (isEnclosedNow) {
        session.burrowCounter = Math.min((session.burrowCounter ?? 0) + 1, 5);
    } else {
        // Плавный спад (-2) для отзывчивости: случайный шаг/прыжок не сбрасывает прогресс.
        session.burrowCounter = Math.max((session.burrowCounter ?? 0) - 2, 0);
    }

    return session.burrowCounter >= 3;
}

/**
 * Держит ли игрок моба в поле зрения (FOV-конус). Считаем угол между взглядом
 * игрока и вектором «глаз игрока -> торс моба». Без учёта преград (окклюзию —
 * позже отдельно). Чистая функция.
 * @returns {{seen: boolean, dot: number}} seen — в конусе ли; dot — косинус угла
 *          (для отладочной подстройки порога).
 */
export function isMobInPlayerView(player, mob, halfFovDeg = VIEW_HALF_FOV_DEG) {
    if (!mob?.isValid) return { seen: false, dot: -1 };
    const m = mob.location;
    // Целимся в торс (y + MOB_AIM_HEIGHT), а не в ступни.
    return isPointInPlayerView(player, { x: m.x, y: m.y + MOB_AIM_HEIGHT, z: m.z }, halfFovDeg);
}

/**
 * Ядро FOV-проверки для ПРОИЗВОЛЬНОЙ точки (переиспользуется спавном для «нет прямой
 * видимости»: кандидат за спиной = вне конуса). Без учёта преград (окклюзию — позже).
 * @param {Player} player
 * @param {{x:number,y:number,z:number}} point — мировая точка (уже с нужной высотой)
 * @returns {{seen: boolean, dot: number}} seen — в конусе ли; dot — косинус угла
 */
export function isPointInPlayerView(player, point, halfFovDeg = VIEW_HALF_FOV_DEG) {
    const eye = player.getHeadLocation();
    const view = player.getViewDirection();

    let tx = point.x - eye.x;
    let ty = point.y - eye.y;
    let tz = point.z - eye.z;
    const len = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (len < 0.001) return { seen: true, dot: 1 };
    tx /= len; ty /= len; tz /= len;

    const dot = view.x * tx + view.y * ty + view.z * tz;
    const threshold = Math.cos(halfFovDeg * Math.PI / 180);
    return { seen: dot >= threshold, dot };
}

/**
 * Все живые сущности Ларсена в измерении (для правила одного — см. selector).
 * getEntities видит только загруженные чанки: орфаны в невыгруженных не тикают.
 * @param {Dimension} dimension
 * @returns {Entity[]}
 */
export function getLarsenEntities(dimension) {
    try {
        return dimension.getEntities({ type: "lars_chase:larsen" });
    } catch (e) {
        return [];
    }
}

/**
 * Обновляет перцепцию на сессии (foundation — пока НИКТО не читает, только debug).
 * Кладёт мгновенные session.seenByPlayer / session.viewDot.
 * @returns {boolean} видит ли игрок моба прямо сейчас
 */
export function updatePerception(player, session) {
    const { seen, dot } = isMobInPlayerView(player, session.mob);
    session.seenByPlayer = seen;
    session.viewDot = dot;
    return seen;
}

/**
 * Находит Y твёрдой поверхности для заданной XZ-позиции.
 * @returns {number|null} высота Y для спавна либо null, если земля не найдена.
 */
export function findPosOnGround(player, targetLoc) {
    const dimension = player.dimension;

    const startX = Math.floor(targetLoc.x);
    const startY = Math.floor(targetLoc.y);
    const startZ = Math.floor(targetLoc.z);

    try {
        const startBlock = dimension.getBlock({ x: startX, y: startY, z: startZ });
        if (!startBlock) return null;

        // СЦЕНАРИЙ 1: точка в воздухе/воде -> ищем землю СНИЗУ
        if (startBlock.isAir || startBlock.isLiquid) {
            for (let y = startY; y >= startY - GROUND_SCAN_RADIUS; y--) {
                const currentBlock = dimension.getBlock({ x: startX, y: y, z: startZ });
                if (!currentBlock) continue;
                if (!currentBlock.isAir && !currentBlock.isLiquid) {
                    return y + 1; // позиция над твёрдым блоком
                }
            }
        }
        // СЦЕНАРИЙ 2: точка в блоке -> ищем свободное место СВЕРХУ
        else {
            for (let y = startY; y <= startY + GROUND_SCAN_RADIUS; y++) {
                const currentBlock = dimension.getBlock({ x: startX, y: y, z: startZ });
                if (!currentBlock) continue;
                if (currentBlock.isAir || currentBlock.isLiquid) {
                    const blockBelow = dimension.getBlock({ x: startX, y: y - 1, z: startZ });
                    if (blockBelow && !blockBelow.isAir && !blockBelow.isLiquid) {
                        return y; // пол свободного пространства
                    }
                }
            }
        }
    } catch (e) {
        return null;
    }

    return null;
}
