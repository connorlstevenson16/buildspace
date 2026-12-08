# BuildSpace installer for Windows. Run it in PowerShell with:
#
#   irm https://raw.githubusercontent.com/connorlstevenson16/buildspace/main/install.ps1 | iex
#
# What it does, in order:
#   1. Checks for Git and Node.js 22+. If one is missing it offers to install it with winget
#      (Windows asks for permission; nothing is installed without your "y").
#   2. Downloads BuildSpace's code to %LOCALAPPDATA%\BuildSpace-source (or updates it if it's there).
#   3. Runs "npm ci" and "npm run install-app" there, which installs the app just for you
#      (no admin rights) and adds Start menu and desktop shortcuts.
# Run the same line again any time to update. It sends nothing anywhere: it only downloads.
#
# Kept to plain ASCII and Windows PowerShell 5.1 syntax on purpose, so it runs on a fresh PC.
# Everything is inside one block so a half-downloaded script can't run half of its steps.

& {
    $ErrorActionPreference = 'Stop'

    # For testing or forks: $env:BUILDSPACE_REPO (where to get the code), $env:BUILDSPACE_DIR
    # (where to keep it), $env:BUILDSPACE_SKIP_APP_INSTALL = '1' (stop before installing the app).
    $repo = 'https://github.com/connorlstevenson16/buildspace.git'
    if ($env:BUILDSPACE_REPO) { $repo = $env:BUILDSPACE_REPO }
    $dir = Join-Path $env:LOCALAPPDATA 'BuildSpace-source'
    if ($env:BUILDSPACE_DIR) { $dir = $env:BUILDSPACE_DIR }
    $minNode = 22

    function Say($text) { Write-Host ''; Write-Host "> $text" -ForegroundColor Cyan }
    function Stop-Install($text) { Write-Host ''; Write-Host $text -ForegroundColor Yellow; throw 'BuildSpace was not installed.' }
    function Test-Program($name) { return [bool](Get-Command $name -CommandType Application -ErrorAction SilentlyContinue) }
    function Update-Path {
        # Programs installed a moment ago are on the PATH Windows keeps, not on this window's copy.
        $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    }
    function Get-NodeMajor {
        if (-not (Test-Program 'node')) { return 0 }
        $v = (& node --version) -replace '^v', ''
        return [int]($v.Split('.')[0])
    }
    function Install-WithWinget($label, $id, $url) {
        if (-not (Test-Program 'winget')) {
            Stop-Install "$label is needed, and this PC has no winget to install it with. Get $label from $url, then run this line again."
        }
        Write-Host ''
        Write-Host "$label is needed and isn't installed (or is too old)." -ForegroundColor Yellow
        $answer = Read-Host "Install $label now with winget? Windows will ask for permission. (y/n)"
        if ($answer -notmatch '^(y|yes)$') {
            Stop-Install "OK, nothing was installed. Get $label from $url, then run this line again."
        }
        & winget install --id $id -e --source winget --accept-source-agreements --accept-package-agreements
        if ($LASTEXITCODE -ne 0) { Stop-Install "winget couldn't install $label. Get it from $url, then run this line again." }
        Update-Path
    }

    try {
        Write-Host ''
        Write-Host 'BuildSpace installer' -ForegroundColor White

        if ($env:OS -ne 'Windows_NT') { Stop-Install 'This installer is for Windows. Mac support is planned.' }

        Say 'Checking for Git and Node.js'
        Update-Path
        if (-not (Test-Program 'git')) { Install-WithWinget 'Git' 'Git.Git' 'https://git-scm.com/download/win' }
        if (-not (Test-Program 'git')) { Stop-Install 'Git was installed, but this window cannot see it yet. Close PowerShell, open it again and run this line again.' }
        if ((Get-NodeMajor) -lt $minNode) { Install-WithWinget "Node.js $minNode or newer" 'OpenJS.NodeJS.LTS' 'https://nodejs.org' }
        if ((Get-NodeMajor) -lt $minNode) { Stop-Install 'Node.js was installed, but this window cannot see it yet. Close PowerShell, open it again and run this line again.' }
        # npm.cmd, not "npm": PowerShell would pick npm.ps1, which Windows blocks by default.
        if (-not (Test-Program 'npm.cmd')) { Stop-Install 'Node.js is here but npm is missing. Reinstall Node.js from https://nodejs.org, then run this line again.' }
        Write-Host "  Git and Node.js $(& node --version) found"

        if (Test-Path (Join-Path $dir '.git')) {
            Say "Updating BuildSpace's code in $dir"
            $origin = (& git -C $dir remote get-url origin)
            if ($origin -ne $repo) { Stop-Install "$dir holds a different project ($origin). Move or delete that folder, then run this line again." }
            & git -C $dir pull --ff-only --quiet
            if ($LASTEXITCODE -ne 0) { Stop-Install "Couldn't update $dir (were files in it changed?). Delete that folder and run this line again; your projects and settings are stored elsewhere and stay." }
        }
        elseif (Test-Path $dir) {
            Stop-Install "$dir already exists and isn't a BuildSpace download. Move or delete it, then run this line again."
        }
        else {
            Say "Downloading BuildSpace to $dir"
            & git clone --quiet --depth 1 --branch main $repo $dir
            if ($LASTEXITCODE -ne 0) { Stop-Install "Couldn't download BuildSpace. Check your internet connection and run this line again." }
        }

        Say 'Getting the libraries it needs (a minute or two the first time)'
        Push-Location $dir
        try {
            & npm.cmd ci --no-fund --no-audit
            if ($LASTEXITCODE -ne 0) { Stop-Install 'npm could not get the libraries. Run this line again; if it keeps failing, open an issue on GitHub with the red text above.' }

            if ($env:BUILDSPACE_SKIP_APP_INSTALL -eq '1') {
                Write-Host ''
                Write-Host 'Stopped before installing the app (BUILDSPACE_SKIP_APP_INSTALL is set).' -ForegroundColor Yellow
                return
            }

            Say 'Installing the app'
            & npm.cmd run install-app
            if ($LASTEXITCODE -ne 0) { Stop-Install 'The app was not installed. If BuildSpace is open, close it and run this line again.' }
        }
        finally { Pop-Location }

        Write-Host ''
        Write-Host 'BuildSpace is installed. Open it from the Start menu or your desktop.' -ForegroundColor Green
        Write-Host '  To update: close BuildSpace and run this same line again.'
        Write-Host "  To uninstall: cd `"$dir`"; npm.cmd run uninstall-app"
    }
    catch {
        Write-Host ''
        Write-Host $_.Exception.Message -ForegroundColor Red
    }
}
