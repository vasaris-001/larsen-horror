// ==========================================
// BASE MARKER — маркер пишет запись базы (BASE_ANCHOR §2)
// ==========================================
// Director-слой, side-effect модуль (подписка на afterEvents), как combatGuard.
// Маркер MVP — ВАНИЛЬНАЯ КРОВАТЬ: взаимодействие с кроватью = «claim» дома. Повторное
// взаимодействие с ДРУГОЙ кроватью = перенос (bindBase перезаписывает ту же запись, §2).
//
// Блок — лишь проекция (§0/§5): слом кровати НЕ ловим и базу НЕ стираем. Кровать снесли —
// декорация потеряна, запись на игроке жива, дом на месте. Единственный «clear» — перенос
// или debug-кнопка.
//
// Будущая механика (вне объёма): конкретная кровать закреплена за игроком, спать на других
// нельзя без смены привязки — она ляжет ПОВЕРХ этой записи.

import { world } from "@minecraft/server";
import { BED_BLOCK_ID, DEBUG_MODE } from "../config";
import { bindBase } from "./base";

world.afterEvents.playerInteractWithBlock.subscribe((ev) => {
    const block = ev.block;
    if (block?.typeId !== BED_BLOCK_ID) return; // маркер — только кровать

    const loc = block.location;
    bindBase(ev.player, { x: loc.x, y: loc.y, z: loc.z }, block.dimension.id);

    if (DEBUG_MODE) {
        // HUD и так покажет базу — это лишь мгновенное подтверждение действия.
        ev.player.sendMessage(`§a[base] дом закреплён: (${loc.x}, ${loc.y}, ${loc.z}) ${block.dimension.id}`);
    }
});
