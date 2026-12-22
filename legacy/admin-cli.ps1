# Cult Cleaner (CC PRO) - Admin CLI v2.45
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = "Cult Cleaner (CC PRO) - Панель Администратора v2.45"

$configPath = Join-Path $PSScriptRoot "boosterx-admin-config.json"

function Load-Config {
    if (-not (Test-Path $configPath)) {
        Write-Host "Файл конфигурации не найден: $configPath" -ForegroundColor Red
        return $null
    }
    try {
        $raw = [System.IO.File]::ReadAllText($configPath, [System.Text.Encoding]::UTF8)
        return ($raw | ConvertFrom-Json)
    } catch {
        Write-Host "Ошибка чтения JSON: $_" -ForegroundColor Red
        return $null
    }
}

function Save-Config($cfg) {
    try {
        $json = $cfg | ConvertTo-Json -Depth 10
        [System.IO.File]::WriteAllText($configPath, $json, [System.Text.Encoding]::UTF8)
        Write-Host "Конфигурация успешно сохранена! Изменения применятся в приложении на лету." -ForegroundColor Green
    } catch {
        Write-Host "Ошибка сохранения JSON: $_" -ForegroundColor Red
    }
}

function Get-MachineGuid {
    try {
        $g = (Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Cryptography" -Name MachineGuid -ErrorAction SilentlyContinue).MachineGuid
        if ($g) { return $g }
    } catch {}
    return "UNKNOWN-GUID"
}

function Show-Header {
    Clear-Host
    Write-Host "===============================================================================" -ForegroundColor Cyan
    Write-Host "                CULT CLEANER (CC PRO) v2.45 — ПАНЕЛЬ АДМИНИСТРАТОРА" -ForegroundColor Yellow
    Write-Host "===============================================================================" -ForegroundColor Cyan
    Write-Host " Конфиг: $configPath" -ForegroundColor DarkGray
    Write-Host " Текущий пользователь Windows: $env:USERNAME" -ForegroundColor Gray
    Write-Host " MachineGuid этого ПК: $(Get-MachineGuid)" -ForegroundColor Gray
    Write-Host ""
}

function Show-MainMenu {
    while ($true) {
        Show-Header
        Write-Host " [1] Управление лицензиями PRO (выдача, отзыв, генерация CCPRO-XXXX-XXXX)" -ForegroundColor White
        Write-Host " [2] Конструктор новостей (добавить, удалить, очистить ленту)" -ForegroundColor White
        Write-Host " [3] Управление ИИ (настройка API-ключа: Groq, Gemini, Pollinations)" -ForegroundColor White
        Write-Host " [4] База уникальных ПК и статистика оптимизаций" -ForegroundColor White
        Write-Host " [5] Показать полное состояние конфигурации" -ForegroundColor White
        Write-Host " [0] Выход" -ForegroundColor DarkGray
        Write-Host ""
        Write-Host "===============================================================================" -ForegroundColor Cyan
        $choice = (Read-Host "Выберите пункт [0-5]").Trim()

        switch ($choice) {
            "1" { Manage-ProLicenses }
            "2" { Manage-News }
            "3" { Manage-Ai }
            "4" { Manage-Stats }
            "5" { Show-FullState }
            "0" { return }
            default { Write-Host "Неверный выбор." -ForegroundColor Red; Start-Sleep -Milliseconds 800 }
        }
    }
}

function Manage-ProLicenses {
    while ($true) {
        Show-Header
        Write-Host "--- УПРАВЛЕНИЕ ЛИЦЕНЗИЯМИ PRO ---" -ForegroundColor Yellow
        Write-Host " [1] Выдать PRO текущему пользователю ($env:USERNAME)" -ForegroundColor White
        Write-Host " [2] Выдать PRO по имени пользователя" -ForegroundColor White
        Write-Host " [3] Отозвать PRO у пользователя" -ForegroundColor White
        Write-Host " [4] Сгенерировать новый ключ (CCPRO-XXXX-XXXX)" -ForegroundColor White
        Write-Host " [0] Назад в главное меню" -ForegroundColor DarkGray
        Write-Host ""
        $c = (Read-Host "Выберите действие [0-4]").Trim()
        $cfg = Load-Config
        if (-not $cfg) { return }

        switch ($c) {
            "1" {
                $u = $env:USERNAME.Trim()
                $exists = $false
                foreach ($p in $cfg.proUsers) { if ($p.ToLower() -eq $u.ToLower()) { $exists = $true } }
                if ($exists) {
                    Write-Host "Пользователь $u уже имеет статус PRO!" -ForegroundColor Yellow
                } else {
                    $list = [System.Collections.ArrayList]@($cfg.proUsers)
                    [void]$list.Add($u)
                    $cfg.proUsers = $list
                    Save-Config $cfg
                    Write-Host "PRO успешно выдан пользователю $u!" -ForegroundColor Green
                }
                Read-Host "Нажмите Enter для продолжения"
            }
            "2" {
                $u = (Read-Host "Введите имя пользователя Windows").Trim()
                if ($u) {
                    $exists = $false
                    foreach ($p in $cfg.proUsers) { if ($p.ToLower() -eq $u.ToLower()) { $exists = $true } }
                    if ($exists) {
                        Write-Host "Пользователь $u уже имеет статус PRO!" -ForegroundColor Yellow
                    } else {
                        $list = [System.Collections.ArrayList]@($cfg.proUsers)
                        [void]$list.Add($u)
                        $cfg.proUsers = $list
                        Save-Config $cfg
                        Write-Host "PRO успешно выдан пользователю $u!" -ForegroundColor Green
                    }
                }
                Read-Host "Нажмите Enter для продолжения"
            }
            "3" {
                $u = (Read-Host "Введите имя пользователя для отзыва PRO").Trim()
                if ($u) {
                    $cfg.proUsers = @($cfg.proUsers | Where-Object { $_.ToLower() -ne $u.ToLower() })
                    Save-Config $cfg
                    Write-Host "PRO отозван у пользователя $u!" -ForegroundColor Yellow
                }
                Read-Host "Нажмите Enter для продолжения"
            }
            "4" {
                $chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
                $p1 = -join ((1..4) | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
                $p2 = -join ((1..4) | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
                $key = "CCPRO-$p1-$p2"
                $list = [System.Collections.ArrayList]@($cfg.validKeys)
                [void]$list.Add($key)
                $cfg.validKeys = $list
                Save-Config $cfg
                Write-Host "Сгенерирован и добавлен новый ключ: $key" -ForegroundColor Green
                Read-Host "Нажмите Enter для продолжения"
            }
            "0" { return }
        }
    }
}

function Manage-News {
    while ($true) {
        Show-Header
        Write-Host "--- КОНСТРУКТОР НОВОСТЕЙ ЛЕНТЫ ---" -ForegroundColor Yellow
        $cfg = Load-Config
        if (-not $cfg) { return }

        Write-Host "Текущих новостей в ленте: $($cfg.news.Count)" -ForegroundColor White
        Write-Host " [1] Показать текущие новости" -ForegroundColor White
        Write-Host " [2] Добавить новость в начало ленты" -ForegroundColor White
        Write-Host " [3] Удалить первую новость" -ForegroundColor White
        Write-Host " [4] Полностью очистить ленту новостей" -ForegroundColor White
        Write-Host " [0] Назад в главное меню" -ForegroundColor DarkGray
        Write-Host ""
        $c = (Read-Host "Выберите действие [0-4]").Trim()

        switch ($c) {
            "1" {
                if ($cfg.news.Count -eq 0) {
                    Write-Host "(лента пуста)" -ForegroundColor DarkGray
                } else {
                    foreach ($n in $cfg.news) {
                        Write-Host "[$($n.date)]" -ForegroundColor Magenta
                        foreach ($l in $n.lines) { Write-Host "   $l" -ForegroundColor Gray }
                    }
                }
                Read-Host "Нажмите Enter для продолжения"
            }
            "2" {
                $date = (Read-Host "Заголовок/Дата (Enter для '14.10.2026 - Developer: $env:USERNAME')").Trim()
                if (-not $date) { $date = "14.10.2026 - Developer: $env:USERNAME" }
                $l1 = (Read-Host "Текст новости (строка 1)").Trim()
                $l2 = (Read-Host "Текст новости (строка 2, опционально)").Trim()
                if ($l1) {
                    $lines = @($l1)
                    if ($l2) { $lines += $l2 }
                    $item = [PSCustomObject]@{ date = $date; lines = $lines }
                    $cfg.news = @($item) + @($cfg.news)
                    Save-Config $cfg
                    Write-Host "Новость добавлена!" -ForegroundColor Green
                }
                Read-Host "Нажмите Enter для продолжения"
            }
            "3" {
                if ($cfg.news.Count -le 1) { $cfg.news = @() } else { $cfg.news = @($cfg.news | Select-Object -Skip 1) }
                Save-Config $cfg
                Write-Host "Первая новость удалена!" -ForegroundColor Yellow
                Read-Host "Нажмите Enter для продолжения"
            }
            "4" {
                $cfg.news = @()
                Save-Config $cfg
                Write-Host "Все новости очищены!" -ForegroundColor Yellow
                Read-Host "Нажмите Enter для продолжения"
            }
            "0" { return }
        }
    }
}

function Manage-Ai {
    while ($true) {
        Show-Header
        Write-Host "--- НАСТРОЙКИ ИИ-МОДУЛЯ ---" -ForegroundColor Yellow
        $cfg = Load-Config
        if (-not $cfg) { return }

        $keyDisplay = if ([string]::IsNullOrWhiteSpace($cfg.aiApiKey)) { "(не задан, бесплатный Pollinations)" } else { $cfg.aiApiKey.Substring(0, [Math]::Min(10, $cfg.aiApiKey.Length)) + "..." }
        Write-Host "Провайдер: $cfg.aiProvider" -ForegroundColor Cyan
        Write-Host "API-ключ:  $keyDisplay" -ForegroundColor Yellow
        Write-Host ""
        Write-Host " [1] Установить API-ключ (Groq 'gsk_', Gemini 'AIza', OpenRouter 'sk-or-')" -ForegroundColor White
        Write-Host " [2] Сбросить на бесплатный Pollinations (удалить ключ)" -ForegroundColor White
        Write-Host " [0] Назад в главное меню" -ForegroundColor DarkGray
        Write-Host ""
        $c = (Read-Host "Выберите действие [0-2]").Trim()

        switch ($c) {
            "1" {
                $k = (Read-Host "Вставьте API-ключ").Trim()
                if ($k) {
                    $cfg.aiApiKey = $k
                    if ($k.StartsWith("gsk_")) { $cfg.aiProvider = "groq" }
                    elseif ($k.StartsWith("AIza")) { $cfg.aiProvider = "gemini" }
                    elseif ($k.StartsWith("sk-or-")) { $cfg.aiProvider = "openrouter" }
                    else { $cfg.aiProvider = "pollinations" }
                    Save-Config $cfg
                    Write-Host "Ключ сохранен! Провайдер: $($cfg.aiProvider)" -ForegroundColor Green
                }
                Read-Host "Нажмите Enter для продолжения"
            }
            "2" {
                $cfg.aiApiKey = ""
                $cfg.aiProvider = "pollinations"
                Save-Config $cfg
                Write-Host "Сброшено на бесплатный сервер Pollinations.ai!" -ForegroundColor Green
                Read-Host "Нажмите Enter для продолжения"
            }
            "0" { return }
        }
    }
}

function Manage-Stats {
    while ($true) {
        Show-Header
        Write-Host "--- БАЗА УНИКАЛЬНЫХ ПК И СТАТИСТИКА ---" -ForegroundColor Yellow
        $cfg = Load-Config
        if (-not $cfg) { return }

        Write-Host "MachineGuid этого ПК:       $(Get-MachineGuid)" -ForegroundColor Cyan
        Write-Host "Уникальных ПК в базе:       $($cfg.totalUsers)" -ForegroundColor Green
        Write-Host "Выполнено оптимизаций всего: $($cfg.totalOptimizations)" -ForegroundColor Green
        Write-Host "Зарегистрированные ПК:" -ForegroundColor Yellow
        foreach ($m in $cfg.registeredMachines) { Write-Host "  - $m" -ForegroundColor DarkCyan }
        Write-Host ""
        Write-Host " [1] Сбросить счетчик оптимизаций на 0" -ForegroundColor White
        Write-Host " [0] Назад в главное меню" -ForegroundColor DarkGray
        Write-Host ""
        $c = (Read-Host "Выберите действие [0-1]").Trim()

        switch ($c) {
            "1" {
                $cfg.totalOptimizations = 0
                Save-Config $cfg
                Write-Host "Счетчик оптимизаций сброшен на 0!" -ForegroundColor Yellow
                Read-Host "Нажмите Enter для продолжения"
            }
            "0" { return }
        }
    }
}

function Show-FullState {
    Show-Header
    Write-Host "--- ТЕКУЩЕЕ СОСТОЯНИЕ КОНФИГУРАЦИИ ---" -ForegroundColor Yellow
    $cfg = Load-Config
    if ($cfg) {
        Write-Host "Версия продукта:             $($cfg.version)" -ForegroundColor Cyan
        Write-Host "Уникальных ПК в базе:        $($cfg.totalUsers)" -ForegroundColor Green
        Write-Host "Выполнено оптимизаций:       $($cfg.totalOptimizations)" -ForegroundColor Green
        Write-Host "ИИ Провайдер:                $($cfg.aiProvider)" -ForegroundColor Magenta
        Write-Host "PRO Пользователи ($($cfg.proUsers.Count)):" -ForegroundColor Yellow
        if ($cfg.proUsers.Count -eq 0) { Write-Host "  (список пуст)" -ForegroundColor DarkGray } else {
            foreach ($u in $cfg.proUsers) { Write-Host "  - $u" -ForegroundColor Green }
        }
        Write-Host "Действующие ключи ($($cfg.validKeys.Count)):" -ForegroundColor Yellow
        foreach ($k in $cfg.validKeys) { Write-Host "  - $k" -ForegroundColor Cyan }
        Write-Host "Новости ($($cfg.news.Count)):" -ForegroundColor Yellow
        foreach ($n in $cfg.news) {
            Write-Host "  [$($n.date)]" -ForegroundColor Magenta
            foreach ($l in $n.lines) { Write-Host "    $l" -ForegroundColor Gray }
        }
    }
    Write-Host ""
    Read-Host "Нажмите Enter для возврата в меню"
}

# Run
Show-MainMenu

