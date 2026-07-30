// ==========================================
// EXECUTION — сервопривод: применение намерения к сущности
// ==========================================
// Servo-слой. Получает объект намерения аргументом и переводит его в команды
// сущности (BP-события групп, позже — entity property). НЕ импортирует ничего
// из director/: не знает, кто выдал намерение, только исполняет его.

/**
 * Безопасный триггер BP-события на мобе (глотает мёртвую/невалидную ссылку).
 */
export function triggerMobEvent(mob, eventName) {
    if (mob && mob.isValid) {
        mob.triggerEvent(eventName);
    }
}

/**
 * Применяет намерение к мобу — теперь ТОЛЬКО зеркалит его в entity property для RP
 * (Моланг читает позу/скорость анимации по lars_chase:intent). Combat-группа больше
 * НЕ здесь: ею владеет resolveCombatGate (selector) потиково, с учётом света —
 * intent.melee задаёт лишь «разрешён ли урон в принципе», а фактический гейт — свет.
 *
 * @param {Entity} mob
 * @param {{name: string}} intent — объект намерения (см. director/intents.js)
 */
export function applyIntent(mob, intent) {
    if (mob?.isValid) {
        try { mob.setProperty("lars_chase:intent", intent.name.toLowerCase()); } catch (e) {}
    }
}

/**
 * Выставляет combat-группу моба (единственный исполнитель гейта боя). Зовётся из
 * resolveCombatGate только на СМЕНЕ режима. melee_attack (движок преследования) не трогаем.
 * @param {Entity} mob
 * @param {boolean} lethal — true -> combat_lethal (урон), false -> combat_disabled (0)
 */
export function setCombatGroup(mob, lethal) {
    triggerMobEvent(mob, lethal ? "lars_chase:combat_lethal" : "lars_chase:combat_disabled");
}

/**
 * Пишет стадию эскалации в entity property (RP: модель/текстура/материал по
 * lars_chase:stage). Стадия приходит АРГУМЕНТОМ — servo не знает про director/escalation.
 * @param {Entity} mob
 * @param {number} stage — 1..4
 */
export function writeMobStage(mob, stage) {
    if (mob?.isValid) {
        try { mob.setProperty("lars_chase:stage", stage); } catch (e) {}
    }
}

/**
 * Спавн моба на готовой позиции (её считает worldModel в director-слое и передаёт
 * сюда — execution не сенсит мир сам). Ставит ссылку в сессию, включает hunting-
 * группу и применяет гейт боя по текущему намерению.
 * @param {Player} player
 * @param {object} session
 * @param {{x:number,y:number,z:number}} pos
 * @param {number} stage — стадия эскалации игрока (пишется в property свежего моба)
 */
export function spawnMob(player, session, pos, stage) {
    try {
        const mob = player.dimension.spawnEntity("lars_chase:larsen", pos);
        session.mob = mob;
        triggerMobEvent(mob, "lars_chase:to_hunting");
        applyIntent(mob, session.intent); // RP-мост намерения (combat-группу выставит resolveCombatGate)
        writeMobStage(mob, stage);         // свежий моб рождается на актуальной стадии (§7.4)
    } catch (e) {
        console.warn(`[lars_chase] spawn failed: ${e}`);
    }
}

/**
 * Убирает моба со сцены (WITHDRAW): событие to_hidden -> instant_despawn.
 * Живая ссылка гаснет сама (isValid=false), сессия занулит её при необходимости.
 */
export function despawnMob(session) {
    triggerMobEvent(session.mob, "lars_chase:to_hidden");
    session.mob = null;
}

/**
 * Жёсткое удаление ПРОИЗВОЛЬНОЙ сущности (правило одного: подмести орфана-Ларсена, не
 * привязанного к сессии). Отлично от despawnMob — тот шлёт событие по session.mob.
 * @param {Entity} mob
 */
export function removeMob(mob) {
    if (mob?.isValid) {
        try { mob.remove(); } catch (e) {}
    }
}

/**
 * Примитив отхода: толкает моба ПРОЧЬ от точки (обычно позиция игрока) импульсом.
 * Скриптовый путь (avoid_mob_type отклонён как ненадёжный) — полный контроль над
 * направлением и силой. Считаем только XZ; малый +y снимает трение о землю, чтобы
 * импульс не гасился сразу.
 * @param {Entity} mob
 * @param {{x:number,y:number,z:number}} fromPos — точка, ОТ которой отходим
 * @param {number} strength — горизонтальная сила импульса (блоков/тик по velocity)
 */
export function pushAwayFrom(mob, fromPos, strength) {
    if (!mob?.isValid) return;

    const loc = mob.location;
    let dx = loc.x - fromPos.x;
    let dz = loc.z - fromPos.z;
    const len = Math.sqrt(dx * dx + dz * dz);

    if (len < 0.001) {
        // Вырожденный случай (моб ровно в точке) — толкаем в произвольную сторону.
        dx = 1; dz = 0;
    } else {
        dx /= len; dz /= len;
    }

    try {
        mob.applyImpulse({ x: dx * strength, y: 0.2, z: dz * strength });
        // Взгляд моба — по направлению ухода (он «поворачивается и уходит в тень», не пятится).
        // MC-yaw для вектора (dx,dz): forward=(-sin y, cos y) => y = atan2(-dx, dz).
        const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
        mob.setRotation({ x: 0, y: yaw });
    } catch (e) {
        console.warn(`[lars_chase] pushAwayFrom failed: ${e}`);
    }
}
