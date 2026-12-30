#!/bin/zsh

# System
sudo defaults write /Library/Preferences/com.apple.airport.bt.plist bluetoothCoexMgmt Hybrid # fix mouse Bluetooth lag
sudo systemsetup -setrestartfreeze on
sysadminctl -screenLock immediate -password -

# Power: display off after 30 min; never sleep on AC, sleep after 60 min on battery
sudo pmset -c displaysleep 30 sleep 0
sudo pmset -b displaysleep 30 sleep 60

# Save/print panels: expanded by default, save locally not to iCloud
defaults write NSGlobalDomain NSNavPanelExpandedStateForSaveMode -bool true
defaults write NSGlobalDomain NSNavPanelExpandedStateForSaveMode2 -bool true
defaults write NSGlobalDomain PMPrintingExpandedStateForPrint -bool true
defaults write NSGlobalDomain PMPrintingExpandedStateForPrint2 -bool true
defaults write NSGlobalDomain NSDocumentSaveNewDocumentsToCloud -bool false
defaults write com.apple.print.PrintingPrefs "Quit When Finished" -bool true

# Keyboard: Tab through all controls, fast key repeat instead of press-and-hold
defaults write NSGlobalDomain AppleKeyboardUIMode -int 3
defaults write NSGlobalDomain ApplePressAndHoldEnabled -bool false
defaults write NSGlobalDomain KeyRepeat -int 1
defaults write NSGlobalDomain InitialKeyRepeat -int 10

# Finder
defaults write NSGlobalDomain AppleShowAllExtensions -bool true
defaults write com.apple.finder _FXSortFoldersFirst -bool true
defaults write com.apple.finder FXDefaultSearchScope -string "SCcf"
defaults write com.apple.finder FXEnableExtensionChangeWarning -bool false
defaults write com.apple.finder WarnOnEmptyTrash -bool false
defaults write com.apple.finder OpenWindowForNewRemovableDisk -bool true
defaults write com.apple.desktopservices DSDontWriteNetworkStores -bool true
defaults write com.apple.desktopservices DSDontWriteUSBStores -bool true
/usr/libexec/PlistBuddy -c "Set :DesktopViewSettings:IconViewSettings:arrangeBy grid" ~/Library/Preferences/com.apple.finder.plist
/usr/libexec/PlistBuddy -c "Set :FK_StandardViewSettings:IconViewSettings:arrangeBy grid" ~/Library/Preferences/com.apple.finder.plist
/usr/libexec/PlistBuddy -c "Set :StandardViewSettings:IconViewSettings:arrangeBy grid" ~/Library/Preferences/com.apple.finder.plist

# Spotlight: skip agent histories and caches, which change constantly (terminal needs Full Disk Access)
spotlight_config=/System/Volumes/Data/.Spotlight-V100/VolumeConfiguration.plist
if sudo plutil -lint -s "$spotlight_config"; then
  spotlight_changed=false
  for dir in ~/.claude ~/.codex ~/.gemini ~/.cache; do # .gemini is Antigravity
    if ! sudo /usr/libexec/PlistBuddy -c "Print :Exclusions" "$spotlight_config" 2>/dev/null | grep -qE "^ *$dir/?$"; then
      sudo /usr/libexec/PlistBuddy -c "Add :Exclusions array" "$spotlight_config" 2>/dev/null
      sudo /usr/libexec/PlistBuddy -c "Add :Exclusions: string $dir" "$spotlight_config" && spotlight_changed=true
    fi
  done
  $spotlight_changed && sudo killall mds # restarts automatically and rereads the list
fi

# Don't auto-open mounted .dmg installers
defaults delete com.apple.frameworks.diskimages auto-open-ro-root
defaults delete com.apple.frameworks.diskimages auto-open-rw-root

# Dock
defaults write com.apple.dock mineffect -string "scale"
defaults write com.apple.dock autohide -bool true

# Misc
defaults write com.apple.screencapture type -string "png"
defaults -currentHost write com.apple.ImageCapture disableHotPlug -bool true # don't open Photos on device plug-in

# Git
git config --global core.editor "hx"
git config --global core.excludesfile ~/.gitignore
