param(
    [Parameter(Mandatory)][string]$Directory,
    [switch]$Demo
)

$ErrorActionPreference = 'Stop'
$required = @(
    'activity-dark-static.svg', 'activity-dark.svg',
    'activity-light-static.svg', 'activity-light.svg'
)
$annualFiles = $required + @('stats.svg', 'streak.svg')
$allowedFiles = $annualFiles + 'languages.svg'
$files = @(Get-ChildItem -LiteralPath $Directory -Force)
if (-not $files.Count -or ($files | Where-Object {
    $_.PSIsContainer -or $_.LinkType -or $_.Name -cnotin $allowedFiles -or $_.Length -gt 60000
})) { throw 'Unexpected asset name, type or size' }
if ($Demo -or ($files | Where-Object { $_.Name -cin $annualFiles })) {
    $expected = if ($Demo) { $required } else { $annualFiles }
    foreach ($name in $expected) {
        if ($name -cnotin $files.Name) { throw "Missing asset: $name" }
    }
}
if ($Demo -and $files.Count -ne $required.Count) {
    throw 'Demo may only contain sample calendar assets'
}

$elements = 'svg', 'title', 'desc', 'style', 'rect', 'text', 'path', 'g', 'circle'
$attributes = @(
    'width', 'height', 'viewBox', 'role', 'aria-labelledby', 'id', 'x', 'y', 'rx',
    'fill', 'stroke', 'stroke-dasharray', 'class', 'font-family', 'font-size',
    'font-weight', 'text-anchor', 'd', 'cx', 'cy', 'r', 'transform'
)
$settings = [System.Xml.XmlReaderSettings]::new()
$settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
$settings.XmlResolver = $null
$settings.MaxCharactersInDocument = 60000
$namespace = 'http://www.w3.org/2000/svg'
$calendarKey = $null
$calendarCounts = $null
$cardNumbers = @{}

foreach ($file in $files) {
    $reader = [System.Xml.XmlReader]::Create($file.FullName, $settings)
    try {
        $document = [System.Xml.XmlDocument]::new()
        $document.XmlResolver = $null
        $document.Load($reader)
    } finally {
        $reader.Dispose()
    }
    $root = $document.DocumentElement
    if ($root.Name -cne 'svg' -or $root.NamespaceURI -cne $namespace -or
        $document.SelectNodes('//processing-instruction()').Count) {
        throw "Unexpected XML root or instruction: $($file.Name)"
    }
    foreach ($node in $document.SelectNodes('//*')) {
        if ($node.NamespaceURI -cne $namespace -or $node.Name -cnotin $elements) {
            throw "Unsupported SVG element: $($node.Name)"
        }
        foreach ($attribute in $node.Attributes) {
            if ($attribute.Name -ceq 'xmlns' -and $node -eq $root -and $attribute.Value -ceq $namespace) {
                continue
            }
            if ($attribute.NamespaceURI -or $attribute.Name -cnotin $attributes) {
                throw "Unsupported SVG attribute: $($attribute.Name)"
            }
            if ($attribute.Name -cin 'fill', 'stroke' -and $attribute.Value -cnotmatch '^(none|#([0-9a-f]{2})\2\2)$') {
                throw "Non-grayscale SVG color: $($attribute.Value)"
            }
        }
    }
    $styles = @($document.GetElementsByTagName('style'))
    foreach ($style in $styles) {
        if ($style.InnerText -match '(?i)url|@import|\\|<!--|</' -or
            $style.InnerText -notmatch '^[\s\w#.@:;{}(),% -]+$') {
            throw "Unexpected SVG CSS: $($file.Name)"
        }
        foreach ($color in [regex]::Matches($style.InnerText, '#[a-fA-F0-9]+')) {
            if ($color.Value -cnotmatch '^#([0-9a-f]{2})\1\1$') { throw "Non-grayscale SVG CSS color" }
        }
        foreach ($declaration in [regex]::Matches($style.InnerText, '(?i)\b(?:fill|stroke)\s*:\s*([^;}]+)')) {
            if ($declaration.Groups[1].Value.Trim() -cnotmatch '^#([0-9a-f]{2})\1\1$') {
                throw 'Unsupported SVG CSS paint'
            }
        }
    }
    if ($file.Name -like 'activity-*') {
        $isStatic = $file.Name -like '*-static.svg'
        $cells = @($document.GetElementsByTagName('rect') | Where-Object {
            $_.GetAttribute('width') -ceq '10' -and [int]$_.GetAttribute('y') -in @(48, 61, 74, 87, 100, 113, 126)
        })
        if ($styles.Count -ne [int](-not $isStatic) -or
            (-not $isStatic -and $styles[0].InnerText -notmatch 'prefers-reduced-motion: no-preference') -or
            $cells.Count -lt 365 -or $cells.Count -gt 367 -or
            [bool]($root.InnerText -match 'Demonstração / Demo') -ne [bool]$Demo) {
            throw "Invalid activity artwork: $($file.Name)"
        }
        $dark = $file.Name -like 'activity-dark*'
        $scale = if ($dark) {
            '#454545', '#737373', '#a0a0a0', '#c7c7c7', '#eeeeee'
        } else {
            '#d0d0d0', '#9a9a9a', '#737373', '#505050', '#252525'
        }
        $firstRow = ([int]$cells[0].GetAttribute('y') - 48) / 13
        $dailyMatches = [regex]::Matches($root.GetElementsByTagName('desc')[0].InnerText, '(\d{4}-\d{2}-\d{2}): (\d+)')
        if (-not $Demo -and $dailyMatches.Count -ne $cells.Count) { throw 'Missing accessible calendar dates' }
        $counts = @()
        $levels = @()
        $previous = $null
        for ($i = 0; $i -lt $cells.Count; $i++) {
            $cell = $cells[$i]
            $index = $firstRow + $i
            $level = [array]::IndexOf($scale, $cell.GetAttribute('fill'))
            if ([int]$cell.GetAttribute('x') -ne (22 + 13 * [math]::Floor($index / 7)) -or
                [int]$cell.GetAttribute('y') -ne (48 + 13 * ($index % 7)) -or
                $cell.GetAttribute('height') -cne '10' -or $level -lt 0) {
                throw "Invalid, missing or overlapping calendar cell: $($file.Name)"
            }
            $levels += $level
            if ($Demo) { continue }
            $day = [datetime]::ParseExact($dailyMatches[$i].Groups[1].Value, 'yyyy-MM-dd', [cultureinfo]::InvariantCulture)
            $count = [long]$dailyMatches[$i].Groups[2].Value
            if (($i -eq 0 -and [int]$day.DayOfWeek -ne $firstRow) -or
                ($i -gt 0 -and ($day - $previous).Days -ne 1) -or
                ($level -eq 0) -ne ($count -eq 0)) {
                throw "Calendar descriptions and cells disagree: $($file.Name)"
            }
            $counts += $count
            $previous = $day
        }
        $key = "$firstRow,$($levels -join ',')|$($dailyMatches.Value -join ',')"
        if ($calendarKey -and $calendarKey -cne $key) { throw 'Calendar variants contain differing data' }
        $calendarKey = $key
        $calendarCounts = $counts
    }
    if ($file.Name -cin 'stats.svg', 'streak.svg') {
        $cardNumbers[$file.Name] = @($document.GetElementsByTagName('text') | Where-Object {
            $_.GetAttribute('text-anchor') -ceq 'end'
        } | ForEach-Object { [long]$_.InnerText })
    }
    Write-Output "SVG valid: $($file.Name)"
}
if ($calendarKey -and -not $Demo) {
    $sum = ($calendarCounts | Measure-Object -Sum).Sum
    $active = @($calendarCounts | Where-Object { $_ -gt 0 }).Count
    $longest = $running = $beforeLast = 0
    foreach ($count in $calendarCounts) {
        $beforeLast = $running
        $running = if ($count -eq 0) { 0 } else { $running + 1 }
        $longest = [math]::Max($longest, $running)
    }
    # Generation and validation can straddle midnight while the latest day is still empty.
    $current = if ($calendarCounts[-1] -eq 0) { 0, $beforeLast } else { $running }
    $stats = $cardNumbers['stats.svg']
    $streak = $cardNumbers['streak.svg']
    if ($stats.Count -ne 2 -or $stats[0] -ne $sum -or $stats[1] -ne $active -or
        $streak.Count -ne 2 -or $streak[1] -ne $longest -or $streak[0] -notin $current) {
        throw 'Card metrics disagree with the calendar'
    }
}
