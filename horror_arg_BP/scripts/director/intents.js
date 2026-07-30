// ==========================================
// INTENTS — таблица намерений (ЧИСТЫЕ ДАННЫЕ)
// ==========================================
// Никакой логики и решений — только спека полос по §3 MIGRATION.md.
// Выбор намерения живёт в selector.js (Шаг 4), тюнинг по стадии — в escalation.js
// (Шаг 7). Здесь — исходные объекты, на которые ссылается session.intent.
//
// Поля объекта намерения:
//   name:   string         — метка для логов (debug показывает intent, не state)
//   band:   { min, max }  — полоса дистанции по XZ (в блоках); max=Infinity = без потолка
//   margin: number        — ширина гистерезисной зоны для пейсинга
//   melee:  boolean        — разрешён ли урон (гейт боя, Шаг 3)
//   budget: number|null    — лимит времени в тиках (null = без ограничения)
//   anchor: "player"|"base"— от какой точки меряется полоса (SABOTAGE — от базы)
//   paced:  boolean        — гоняет ли пейсинг мобом (SIEGE/WITHDRAW — нет, моб не ходит)
//   pressureMul: number    — множитель звукового давления (audioPressure)
//
// ВАЖНО: объекты заморожены. session.intent ссылается на общий синглтон, поэтому
// мутировать его нельзя — tune(intent, stage) (escalation.js) обязан возвращать КОПИЮ.

import { TIMERS } from "../config";

function deepFreeze(obj) {
    for (const value of Object.values(obj)) {
        if (value && typeof value === "object") deepFreeze(value);
    }
    return Object.freeze(obj);
}

export const INTENTS = deepFreeze({
    // Базовое преследование-стелс — ровно текущая полоса 15–35.
    STALK: {
        name: "STALK",
        band: { min: 15, max: 35 },
        margin: 4,
        melee: false,
        budget: null,
        anchor: "player",
        paced: true,
        pressureMul: 1.0
    },

    // Осада норы: моб замер у входа (movement 0), пейсинг не нужен.
    SIEGE: {
        name: "SIEGE",
        band: { min: 0, max: 2 }, // "у входа в нору" — уточнится позже
        margin: 2,
        melee: false,
        budget: 2400,
        anchor: "player",
        paced: false,
        pressureMul: 0.9
    },

    // Отход/кулдаун: моба нет (despawn), давления и пейсинга нет.
    // budget = длительность DORMANT-кулдауна; читается в selector.runDormant.
    // База = TIMERS.COOLDOWN (честит FAST_TIMERS); escalation.tune её укорачивает по стадии.
    WITHDRAW: {
        name: "WITHDRAW",
        band: { min: 60, max: Infinity },
        margin: 0,
        melee: false,
        budget: TIMERS.COOLDOWN,
        anchor: "player",
        paced: false,
        pressureMul: 0.0
    },

    // Дневной режим: моб не хантит, выслеживает на расстоянии (подключён в selector по daylight).
    OBSERVE: {
        name: "OBSERVE",
        band: { min: 30, max: 60 },
        margin: 6,
        melee: false,
        budget: null,
        anchor: "player",
        paced: true,
        pressureMul: 0.5
    },
    // СЕМЯ (только данные, не выбирается): дневные диверсии со средой (ломать деревья и т.п.).
    // anchor "base" — полоса считается от базы игрока, не от игрока (§5 MIGRATION.md). Будущий
    // дневной планировщик будет чередовать OBSERVE <-> SABOTAGE.
    SABOTAGE: {
        name: "SABOTAGE",
        band: { min: 0, max: 24 },
        margin: 4,
        melee: false,
        budget: null,
        anchor: "base",
        paced: true,
        pressureMul: 0.3
    },
    CHASE: {
        name: "CHASE",
        band: { min: 0, max: Infinity }, // без потолка — идёт вплотную (band не читается: paced=false)
        margin: 0,
        melee: true,
        budget: 900,
        anchor: "player",
        paced: false, // не пасётся — прёт на фикс-скорости (speed_catchup), пейсинг его пропускает
        pressureMul: 1.0
    }
});
