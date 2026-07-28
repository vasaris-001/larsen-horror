// ==========================================
// SPAWN — политика точки появления моба (director)
// ==========================================
// «Где родить моба» — отдельно от «когда» (это решает selector). Базовое правило:
// спавн «за спиной» в СЛЕПОМ КОНУСЕ игрока (инвариант: и спавн, и деспавн — только вне
// FOV). Диспетчер выбирает ветку по стадии эскалации; добавить ветку = дописать функцию
// параметров + строку в pickSpawnStrategy, ядро (sample/validate) не трогается.
//
// «Нет прямой видимости» = готовая перцепция worldModel.isPointInPlayerView (FOV-конус).
// Окклюзию (спавн за преградой в поле зрения) — позже отдельным шагом.

import { SPAWN } from "../config";
import { findPosOnGround, isPointInPlayerView, MOB_AIM_HEIGHT } from "./worldModel";
import { getStage } from "./escalation";

/**
 * Параметры ветки спавна по текущей стадии.
 *   behindBack     — база: дальше (35–45) и шире арка (разброс по направлению).
 *   narrativeClose — stage >= NARRATIVE_STAGE: ближе (18–26) и уже арка («в затылок»),
 *                    давящее присутствие. По-прежнему ВНЕ FOV (инвариант держим).
 */
function pickSpawnStrategy(player) {
    if (getStage(player) >= SPAWN.NARRATIVE_STAGE) {
        return {
            name: "narrativeClose",
            distMin: SPAWN.NARR_DIST_MIN,
            distMax: SPAWN.NARR_DIST_MAX,
            arcDeg: SPAWN.NARRATIVE_ARC_DEG
        };
    }
    return {
        name: "behindBack",
        distMin: SPAWN.DIST_MIN,
        distMax: SPAWN.DIST_MAX,
        arcDeg: SPAWN.REAR_ARC_DEG
    };
}

/**
 * Один кандидат «за спиной»: направление берём из BODY-YAW (getRotation().y) — устойчиво,
 * даже когда игрок смотрит вверх/вниз (view-вектор там вырождается). Плюс случайный поворот
 * в пределах арки и случайная дистанция в полосе ветки.
 * @returns {{x:number,y:number,z:number}} XZ-цель на уровне ног игрока (Y уточнит грунт)
 */
function sampleRearCandidate(player, params) {
    const loc = player.location;
    const yaw = player.getRotation().y * Math.PI / 180; // MC yaw: 0=+Z(юг), 90=-X(запад)
    // forward = (-sin yaw, cos yaw); «назад» = +180°. Добавляем разброс в пределах арки.
    const jitter = (Math.random() * 2 - 1) * params.arcDeg * Math.PI / 180;
    const back = yaw + Math.PI + jitter;
    const dirX = -Math.sin(back);
    const dirZ = Math.cos(back);
    const dist = params.distMin + Math.random() * (params.distMax - params.distMin);
    return { x: loc.x + dirX * dist, y: loc.y, z: loc.z + dirZ * dist };
}

/**
 * Проверка кандидата: есть твёрдая земля И торс кандидата ВНЕ поля зрения игрока.
 * @returns {{x:number,y:number,z:number}|null} готовая позиция на грунте либо null
 */
function validate(player, candidate) {
    const groundY = findPosOnGround(player, candidate);
    if (groundY === null) return null; // земля не найдена (воздух/обрыв)

    const pos = { x: candidate.x, y: groundY, z: candidate.z };
    const { seen } = isPointInPlayerView(player, {
        x: pos.x, y: pos.y + MOB_AIM_HEIGHT, z: pos.z
    });
    if (seen) return null; // в поле зрения — спавнить нельзя (инвариант)
    return pos;
}

/**
 * Точка бесшовного спавна «за спиной» в слепом конусе. Ветка — по стадии. До SPAWN.RETRY
 * попыток за тик; не нашли валидного кандидата -> null (Директор попробует на следующем тике).
 * @param {Player} player
 * @param {object} session — зарезервирован для будущих веток (база игрока, история позиций)
 * @returns {{x:number,y:number,z:number}|null}
 */
export function computeSpawnPos(player, session) {
    const params = pickSpawnStrategy(player);
    for (let i = 0; i < SPAWN.RETRY; i++) {
        const pos = validate(player, sampleRearCandidate(player, params));
        if (pos) return pos;
    }
    return null;
}
