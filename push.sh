#!/bin/bash

# Заменяем пути на свои
BP_PATH="./horror_arg_BP"
RP_PATH="./horror_arg_RP"
TARGET="/sdcard/Android/data/com.mojang.minecraftpe/files/games/com.mojang"

echo "Пушим бихейвиор..."
adb push $BP_PATH $TARGET/development_behavior_packs/

echo "Пушим ресурсы..."
adb push $RP_PATH $TARGET/development_resource_packs/

echo "--------------------------------------------------------"
echo "Готово! Перезайди в мир."
echo "--------------------------------------------------------"
