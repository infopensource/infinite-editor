# Run with Windows PowerShell or pwsh on Windows with Microsoft Word installed.
$ErrorActionPreference = 'Stop'
$fixturePath = Join-Path $PSScriptRoot '../tests/fixtures/word_counts.json'
$cases = Get-Content -LiteralPath $fixturePath -Raw -Encoding UTF8 | ConvertFrom-Json
$word = $null
$document = $null
$mismatches = @()

try {
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $document = $word.Documents.Add()
    Write-Output "Microsoft Word $($word.Version), build $($word.Build)"

    foreach ($case in $cases) {
        $document.Content.Text = $case.text
        # wdStatisticWords = 0; do not use the Words.Count collection.
        $actual = $document.ComputeStatistics(0, $false)
        if ($actual -ne $case.count) {
            $mismatches += [PSCustomObject]@{
                Text = $case.text
                Expected = $case.count
                Word = $actual
            }
        }
    }
} finally {
    if ($null -ne $document) {
        $document.Close(0)
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($document)
    }
    if ($null -ne $word) {
        $word.Quit()
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word)
    }
}

if ($mismatches.Count -gt 0) {
    $mismatches | Format-Table -Wrap -AutoSize | Out-Host
    throw "$($mismatches.Count) Word count reference cases differ."
}
Write-Output "All $($cases.Count) reference cases match Word."
