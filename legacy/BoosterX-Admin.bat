@echo off
chcp 65001 >nul
title Cult Cleaner (CC PRO) - Admin Panel v2.45
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0admin-cli.ps1"
