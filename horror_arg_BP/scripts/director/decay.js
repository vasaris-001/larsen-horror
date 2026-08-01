// ==========================================
// DECAY — потребитель-стаб деградации (BASE_ANCHOR §4)
// ==========================================
// Director-лист. Нагрузочный тест якоря: доказать, что база ГОТОВА нести потребителя —
// потребитель читает данные из ОДНОГО чистого источника (session.base, обновлённого
// refreshBase) и гейтит работу по exists ПЕРВЫМ (§1, ловушка #2).
//
// Пока это СТАБ (не реальная деградация/осада): +1 за игровой день, только если база есть.
// Реальная механика деградации/поддержания (radius/integrity) — потом, структура уже готова.

import { world } from "@minecraft/server";

/**
 * Тик счётчика деградации (зовётся из selector каждый director-тик).
 *   - Считаем границу дня по world.getDay() (глобальный день мира).
 *   - Первый тик сессии просто фиксирует lastDay (без инкремента).
 *   - Новый день: если база ЕСТЬ (session.base) -> decay++; базы нет -> пауза (не тикаем,
 *     lastDay всё равно двигаем — без догоняющего всплеска при возврате базы).
 * @param {Player} player — не используется напрямую (день глобальный), но держим сигнатуру
 *   потребителя единой с прочими update-функциями selector.
 * @param {object} session
 */
export function updateDecay(player, session) {
    const day = world.getDay();

    if (session.lastDay === null || session.lastDay === undefined) {
        session.lastDay = day; // инициализация: первый замер, без тика
        return;
    }

    if (day > session.lastDay) {
        session.lastDay = day;
        if (session.base) session.decay += 1; // exists-гейт: без базы деградации нет
    }
}
