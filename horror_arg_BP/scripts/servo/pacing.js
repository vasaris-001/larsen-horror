// ==========================================
// PACING GOVERNOR (servo)
// ==========================================
// Микро-FSM внутри ACTIVE-фазы: держит моба в полосе намерения (intent.band) по
// горизонтали — не догоняя и не отставая. Полоса приходит из session.intent, не
// из констант, поэтому пейсинг не знает, кто и как её задал.

import { system, world } from "@minecraft/server";
import { directorSession } from "../session";
import { EntityState, PACING } from "../config";
import { triggerMobEvent } from "./execution";
import { horizontalDistance } from "../geometry";

const PacingMode = {
    CATCHUP: "CATCHUP",
    MATCH: "MATCH",
    HOLDBACK: "HOLDBACK"
};

// Маппинг режим -> ивент в BP. Держим отдельно, чтобы переименование
// неймспейса было в одном месте, а не размазано по switch'ам.
const PACING_EVENTS = {
    [PacingMode.CATCHUP]:  "lars_chase:speed_catchup",
    [PacingMode.MATCH]:    "lars_chase:speed_match",
    [PacingMode.HOLDBACK]: "lars_chase:speed_holdback"
};

/**
 * ЧИСТАЯ функция: (текущий режим, дистанция) -> новый режим.
 * Без side-effects и без доступа к миру — её можно тестировать отдельно,
 * прогнав через неё массив дистанций и проверив, что нет дребезга.
 *
 * Гистерезис: пороги ЗАВИСЯТ ОТ ТЕКУЩЕГО РЕЖИМА.
 * Вход в режим — по «чистой» границе. Выход — только когда дистанция
 * ушла вглубь на MARGIN. Принцип термостата.
 *
 * Полоса берётся из НАМЕРЕНИЯ (intent.band/intent.margin), не из констант —
 * сервопривод не знает, кто выдал намерение, только исполняет его полосу.
 */
function resolvePacingMode(currentMode, distance, intent) {
    const BAND_MIN = intent.band.min;
    const BAND_MAX = intent.band.max;
    const MARGIN = intent.margin;

    switch (currentMode) {
        case PacingMode.CATCHUP:
            // Уже догоняем. Отпускаем газ только когда реально сократили разрыв
            // до 31, а не сразу на 35 — иначе будет дребезг на границе.
            return distance <= BAND_MAX - MARGIN
                ? PacingMode.MATCH
                : PacingMode.CATCHUP;

        case PacingMode.HOLDBACK:
            // Уже придерживаемся (стоим/крадёмся). Возобновляем ход только
            // когда игрок реально оторвался до 19, а не сразу на 15.
            return distance >= BAND_MIN + MARGIN
                ? PacingMode.MATCH
                : PacingMode.HOLDBACK;

        case PacingMode.MATCH:
        default:
            // В полосе. Выходим по чистым границам, без запаса.
            if (distance > BAND_MAX) return PacingMode.CATCHUP;
            if (distance < BAND_MIN) return PacingMode.HOLDBACK;
            return PacingMode.MATCH;
    }
}

/**
 * Вызывается раз в CHECK_INTERVAL тиков, только когда моб ACTIVE и намерение ходовое.
 */
function updatePacing(player, session) {
    const mob = session.mob;
    if (!mob || !mob.isValid) return;

    // Игрок ушёл в Незер/Энд — сравнивать координаты бессмысленно.
    if (mob.dimension.id !== player.dimension.id) return;

    // Моб заморожен у границы света/очага (медлит на кромке ИЛИ удержан у очага): скоростью тогда
    // владеет resolveLightBehavior (movement 0 через state_lightheld), не пейсинг. Пропускаем И
    // ОБНУЛЯЕМ режим — иначе на разморозке (to_hunting -> speed_match) тащится протухший
    // HOLDBACK/CATCHUP: моб либо остаётся медленным (будто всё ещё медлит), либо прёт как в CHASE.
    // Обнулённый режим заставит пейсинг пересобрать скорость с чистого MATCH по реальной дистанции.
    // pushedThrough НЕ заморожен (моб идёт сквозь свет) — там пейсинг работает штатно.
    if (session.lightHeld || session.hearthHeld) {
        session.pacingMode = null;
        return;
    }

    const intent = session.intent;

    // Точка привязки полосы определяется намерением: обычно игрок, но у SABOTAGE
    // (anchor "base") — база игрока. Сервопривод умеет мерить до любого якоря.
    const anchorPos = resolveAnchorPos(intent.anchor, player, session);

    const distance = horizontalDistance(anchorPos, mob.location);
    const previous = session.pacingMode ?? PacingMode.MATCH;
    const next = resolvePacingMode(previous, distance, intent);

    session.lastDistance = distance;

    // Ивент шлём ТОЛЬКО на смену режима, а не каждую проверку.
    // Иначе это 2 triggerEvent в секунду на пустом месте.
    if (next !== previous) {
        session.pacingMode = next;
        triggerMobEvent(mob, PACING_EVENTS[next]);
        console.log(`[larsen] pacing ${previous} -> ${next} (d=${distance.toFixed(1)})`);
    }
}

/**
 * Резолвит точку привязки полосы по anchor намерения.
 * "base" читает якорь базы из сессии (session.base — обновлён refreshBase в director-тике,
 * источник — dynamic property игрока). Базы нет -> фолбэк на игрока. Servo не импортит
 * director: берёт готовую запись из сессии, как session.light/session.intent.
 */
function resolveAnchorPos(anchor, player, session) {
    if (anchor === "base") {
        return session.base?.pos ?? player.location;
    }
    return player.location;
}

// Отдельный интервал: каденс Директора (раз в секунду, дёшево)
// намеренно развязан с каденсом пейсинга (2 раза в секунду).
system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        const session = directorSession.get(player.id);
        if (!session) continue;
        // Пейсинг гоняет мобом только когда сущность есть (ACTIVE) и намерение
        // ходовое (intent.paced). В SIEGE/WITHDRAW моб не ходит — пропускаем.
        if (session.state !== EntityState.ACTIVE) continue;
        if (!session.intent?.paced) continue;
        updatePacing(player, session);
    }
}, PACING.CHECK_INTERVAL);
