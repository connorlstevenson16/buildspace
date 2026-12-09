#!/bin/bash
# BuildSpace installer for macOS. Run it in Terminal with:
#
#   curl -fsSL https://raw.githubusercontent.com/connorlstevenson16/buildspace/main/install.sh | bash
#
# What it does, in order:
#   1. Checks for Git and Node.js 22+. If one is missing it says how to get it (for Node.js it
#      offers Homebrew when you have it; nothing is installed without your "y").
#   2. Downloads BuildSpace's code to ~/Library/Application Support/BuildSpace-source (or updates it).
#   3. Runs "npm ci" and "npm run install-app" there, which builds BuildSpace.app on your Mac and
#      puts it in your own Applications folder (~/Applications; no password needed).
# Run the same line again any time to update. It sends nothing anywhere: it only downloads.
#
# Everything is inside one function, called on the last line, so a half-downloaded script can't
# run half of its steps.
# NOT YET RUN ON A REAL MAC: written on Windows.

main() {
  # For testing or forks: BUILDSPACE_REPO (where to get the code), BUILDSPACE_DIR (where to keep
  # it), BUILDSPACE_SKIP_APP_INSTALL=1 (stop before installing the app).
  local repo="${BUILDSPACE_REPO:-https://github.com/connorlstevenson16/buildspace.git}"
  local dir="${BUILDSPACE_DIR:-$HOME/Library/Application Support/BuildSpace-source}"
  local min_node=22

  say() { printf '\n\033[36m> %s\033[0m\n' "$1"; }
  stop() { printf '\n\033[33m%s\033[0m\n\nBuildSpace was not installed.\n' "$1"; exit 1; }
  has() { command -v "$1" >/dev/null 2>&1; }
  node_major() {
    has node || { echo 0; return; }
    node --version 2>/dev/null | sed -e 's/^v//' -e 's/\..*//' | grep -E '^[0-9]+$' || echo 0
  }
  # The script itself arrives on standard input (curl | bash), so questions are asked on the screen.
  ask() {
    local answer=''
    [ -r /dev/tty ] || return 1
    printf '%s (y/n) ' "$1" > /dev/tty
    read -r answer < /dev/tty || return 1
    case "$answer" in y|Y|yes|Yes|YES) return 0 ;; *) return 1 ;; esac
  }

  printf '\nBuildSpace installer\n'
  [ "$(uname -s)" = "Darwin" ] || stop 'This installer is for macOS. On Windows, use the PowerShell line in the README.'

  say 'Checking for Git and Node.js'
  # Every Mac has a "git" that is only a stand-in until Apple's developer tools are installed.
  if ! xcode-select -p >/dev/null 2>&1 && [ "$(command -v git)" = "/usr/bin/git" -o -z "$(command -v git)" ]; then
    stop 'Git is needed. Run this, click Install in the window that opens, wait for it to finish, then run this line again:

    xcode-select --install'
  fi

  if [ "$(node_major)" -lt "$min_node" ]; then
    printf '\n\033[33mNode.js %s or newer is needed and is not installed (or is too old).\033[0m\n' "$min_node"
    if has brew && ask 'Install Node.js now with Homebrew?'; then
      brew install node || stop 'Homebrew could not install Node.js. Get it from https://nodejs.org, then run this line again.'
      hash -r
    else
      stop 'Get Node.js (the LTS version) from https://nodejs.org, then open a new Terminal window and run this line again.'
    fi
    [ "$(node_major)" -ge "$min_node" ] || stop 'Node.js was installed, but this window cannot see it yet. Open a new Terminal window and run this line again.'
  fi
  has npm || stop 'Node.js is here but npm is missing. Reinstall Node.js from https://nodejs.org, then run this line again.'
  printf '  Git and Node.js %s found\n' "$(node --version)"

  if [ -d "$dir/.git" ]; then
    say "Updating BuildSpace's code in $dir"
    local origin
    origin="$(git -C "$dir" remote get-url origin 2>/dev/null)"
    [ "$origin" = "$repo" ] || stop "$dir holds a different project ($origin). Move or delete that folder, then run this line again."
    git -C "$dir" pull --ff-only --quiet || stop "Couldn't update $dir (were files in it changed?). Delete that folder and run this line again; your projects and settings are stored elsewhere and stay."
  elif [ -e "$dir" ]; then
    stop "$dir already exists and isn't a BuildSpace download. Move or delete it, then run this line again."
  else
    say "Downloading BuildSpace to $dir"
    mkdir -p "$(dirname "$dir")"
    git clone --quiet --depth 1 --branch main "$repo" "$dir" || stop "Couldn't download BuildSpace. Check your internet connection and run this line again."
  fi

  say 'Getting the libraries it needs (a minute or two the first time)'
  cd "$dir" || stop "Couldn't open $dir."
  npm ci --no-fund --no-audit || stop 'npm could not get the libraries. Run this line again; if it keeps failing, open an issue on GitHub with the text above.'

  if [ "${BUILDSPACE_SKIP_APP_INSTALL:-}" = "1" ]; then
    printf '\n\033[33mStopped before installing the app (BUILDSPACE_SKIP_APP_INSTALL is set).\033[0m\n'
    return 0
  fi

  say 'Installing the app'
  npm run install-app || stop 'The app was not installed. If BuildSpace is open, quit it (Cmd+Q) and run this line again.'

  printf '\n\033[32mBuildSpace is installed. Open it from Spotlight (Cmd+Space) or Launchpad.\033[0m\n'
  printf '  To update: quit BuildSpace and run this same line again.\n'
  printf '  To uninstall: cd "%s" && npm run uninstall-app\n' "$dir"
}

main "$@"
