param(
    [ValidateSet('x64', 'arm64')]
    [string]$Arch = $(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }),
    [string]$OutputDirectory = ''
)
$ErrorActionPreference = 'Stop'

# Build on Windows with Visual Studio/MSBuild. Only SDK/loader assemblies are shipped, not a browser runtime.
if ($env:OS -ne 'Windows_NT') { throw 'Build this companion on Windows.' }
$repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../..'))
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $outputDirectory = Join-Path $repositoryRoot 'build/apple-music-native/windows'
} else {
    $outputDirectory = [IO.Path]::GetFullPath($OutputDirectory).TrimEnd('\', '/')
}
$intermediateDirectory = Join-Path $repositoryRoot "build/apple-music-native/windows-$Arch-obj"
$platformTarget = if ($Arch -eq 'arm64') { 'ARM64' } else { 'x64' }
$project = Join-Path $PSScriptRoot 'FoliaAppleMusicCompanion.csproj'
$msbuild = Get-Command msbuild -ErrorAction SilentlyContinue
if ($msbuild) {
    $msbuildPath = $msbuild.Source
} else {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
    if (-not (Test-Path $vswhere)) { throw 'Install Visual Studio Build Tools with .NET desktop build tools and .NET Framework 4.8 targeting pack.' }
    $msbuildPath = & $vswhere -latest -products '*' -requires Microsoft.Component.MSBuild -find 'MSBuild/**/Bin/MSBuild.exe' | Select-Object -First 1
    if (-not $msbuildPath) { throw 'MSBuild was not found.' }
}
& $msbuildPath $project /restore /p:Configuration=Release "/p:PlatformTarget=$platformTarget" "/p:RestoreSources=https://api.nuget.org/v3/index.json" "/p:OutputPath=$outputDirectory/" "/p:BaseIntermediateOutputPath=$intermediateDirectory/" /nologo
if ($LASTEXITCODE -ne 0) { throw 'Native companion build failed.' }
# Ensure the target architecture's WebView2Loader.dll sits next to the executable (net48 arm64 puts it under runtimes/).
$runtimeLoader = Join-Path $outputDirectory "runtimes/win-$Arch/native/WebView2Loader.dll"
$rootLoader = Join-Path $outputDirectory 'WebView2Loader.dll'
if (Test-Path $runtimeLoader) {
    Copy-Item -Force $runtimeLoader $rootLoader
}
if (-not (Test-Path $rootLoader)) {
    throw "WebView2Loader.dll was not produced for $Arch in $outputDirectory"
}
Write-Output (Join-Path $outputDirectory 'FoliaAppleMusicCompanion.exe')
