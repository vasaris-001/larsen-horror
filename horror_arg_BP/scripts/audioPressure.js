/**
 * Audio Pressure Context — "звуковое давление".
 *
 * Заделка на будущее. Считается КАЖДЫЙ тик Директора параллельно с FSM.
 * Идея: не привязывать звуки жёстко к переходам состояний, а держать
 * непрерывную метрику "напряжения" (0..1), которая зависит от дистанции
 * моб↔игрок и текущей фазы. Эта метрика решает, какие ambient-звуки
 * триггерить и как часто.
 *
 * Класс намеренно НЕ знает про world/system и ничего не проигрывает сам —
 * он только принимает решения и отдаёт параметры звука ({volume, pitch}).
 * Сам playSound (dimension.playSound / player.playSound) зовёт main.js.
 * Так его легко тестировать и переиспользовать на будущих мобах.
 */

// Дистанции в блоках, на которых начинается/заканчивается "давление".
const PRESSURE_NEAR = 8;   // ближе этого — давление максимально (1.0)
const PRESSURE_FAR = 48;   // дальше этого — давления нет (0.0)

// Кулдауны в тиках Директора (1 ед = один вызов update = ~1 сек реального времени).
const FOOTSTEP_COOLDOWN = 4;
const WHISPER_COOLDOWN = 8;

// Порог давления, выше которого звук вообще имеет смысл играть.
const FOOTSTEP_MIN_PRESSURE = 0.25;
const WHISPER_MIN_PRESSURE = 0.55;

// Диапазоны громкости: интерполируются по нормированному давлению над порогом
// (на пороге — min, при pressure=1 — max). Ближе/напряжённее → громче.
const FOOTSTEP_VOLUME = { min: 0.5, max: 1.0 };
const WHISPER_VOLUME = { min: 0.6, max: 0.95 };

// Диапазоны питча: лёгкий рандом на каждый проигрыш, чтобы не приедалось.
const FOOTSTEP_PITCH = { min: 0.95, max: 1.05 };
const WHISPER_PITCH = { min: 0.97, max: 1.03 };

function _distance(a, b) {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function _lerp(min, max, t) {
    return min + (max - min) * t;
}

function _randRange({ min, max }) {
    return min + Math.random() * (max - min);
}

export class AudioPressureContext {
    constructor() {
        this.pressure = 0;        // текущее давление 0..1
        this.distance = Infinity; // последняя измеренная дистанция моб↔игрок
        this._footstepCd = 0;     // оставшиеся тики кулдауна шагов
        this._whisperCd = 0;      // оставшиеся тики кулдауна шёпота
    }

    /**
     * Пересчитать давление на текущий тик.
     * @param {Player} player
     * @param {Entity|null} mob — живая ссылка на моба (session.mob), может быть null
     * @param {{pressureMul: number}|null} intent — текущее намерение; его pressureMul
     *        модулирует давление (STALK 1.0, SIEGE 0.9, WITHDRAW 0.0 и т.д.)
     */
    update(player, mob, intent) {
        if (this._footstepCd > 0) this._footstepCd--;
        if (this._whisperCd > 0) this._whisperCd--;

        // Нет живого моба -> нет давления.
        if (!mob || !mob.isValid) {
            this.distance = Infinity;
            this.pressure = 0;
            return;
        }

        this.distance = _distance(player.location, mob.location);

        // Линейная интерполяция дистанции в давление [0..1], где ближе = больше.
        let proximity;
        if (this.distance <= PRESSURE_NEAR) {
            proximity = 1;
        } else if (this.distance >= PRESSURE_FAR) {
            proximity = 0;
        } else {
            proximity = 1 - (this.distance - PRESSURE_NEAR) / (PRESSURE_FAR - PRESSURE_NEAR);
        }

        // Намерение модулирует давление: в SIEGE игрок прячется — напряжение
        // держим высоким даже на дистанции (моб "караулит"); в WITHDRAW моба
        // фактически нет — глушим. Множитель приходит полем intent.pressureMul.
        this.pressure = proximity * (intent?.pressureMul ?? 0.5);
    }

    /**
     * Cue далёких шагов: играем на среднем давлении, не в упор.
     * @returns {{volume: number, pitch: number}|null} параметры звука либо null.
     */
    footstepCue() {
        if (this._footstepCd > 0) return null;
        if (this.pressure < FOOTSTEP_MIN_PRESSURE) return null;
        this._footstepCd = FOOTSTEP_COOLDOWN;
        return this._buildCue(FOOTSTEP_MIN_PRESSURE, FOOTSTEP_VOLUME, FOOTSTEP_PITCH);
    }

    /**
     * Cue шёпота: только на высоком давлении (моб близко / караулит).
     * @returns {{volume: number, pitch: number}|null} параметры звука либо null.
     */
    whisperCue() {
        if (this._whisperCd > 0) return null;
        if (this.pressure < WHISPER_MIN_PRESSURE) return null;
        this._whisperCd = WHISPER_COOLDOWN;
        return this._buildCue(WHISPER_MIN_PRESSURE, WHISPER_VOLUME, WHISPER_PITCH);
    }

    /**
     * Собирает {volume, pitch} из текущего давления: громкость линейно растёт
     * от порога (min) до pressure=1 (max), питч — случайный из диапазона.
     */
    _buildCue(minPressure, volumeRange, pitchRange) {
        const t = (this.pressure - minPressure) / (1 - minPressure); // 0..1 над порогом
        return {
            volume: _lerp(volumeRange.min, volumeRange.max, t),
            pitch: _randRange(pitchRange)
        };
    }
}
