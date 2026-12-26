#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p tools/blender-astra/assets
curl -L --fail -o tools/blender-astra/assets/Z-Anatomy.zip https://raw.githubusercontent.com/Z-Anatomy/Models-of-human-anatomy/master/Z-Anatomy.zip
printf '%s\n' 'e029688545627bd0214b269e1063143abb580aad72b2c2445d6d8a9a0d9da736  tools/blender-astra/assets/Z-Anatomy.zip' | sha256sum -c -
unzip -o tools/blender-astra/assets/Z-Anatomy.zip Z-Anatomy/Startup.blend -d tools/blender-astra/assets
