"""Render Night Desk's shared animal faces for Herdr's isolated mod directories."""
import json
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw


def main():
    mods = Path(__file__).resolve().parents[1] / "mods"
    activity = mods / "night-desk-activity"
    source = (activity / "characters.js").read_text(encoding="utf-8")
    source = source.replace('import { div } from "gpui-kit";', "", 1)
    source += """
console.log(JSON.stringify({selector: animalIndex.toString(),
  faces: ANIMALS.map((_animal, index) => portraitPixels(index))}));
"""
    result = subprocess.run(["node", "--input-type=module"], input=source, text=True,
                            encoding="utf-8", capture_output=True, check=True)
    data = json.loads(result.stdout)
    faces = data["faces"]
    assets = activity / "portraits"
    assets.mkdir(exist_ok=True)
    scale = 3
    for index, rectangles in enumerate(faces):
        frame = Image.new("RGBA", (20 * scale, 20 * scale))
        draw = ImageDraw.Draw(frame)
        for x, y, width, height, ink in rectangles:
            draw.rectangle((x * scale, y * scale, (x + width) * scale - 1, (y + height) * scale - 1), fill=ink)
        frame.save(assets / f"{index}.png")

    module = 'import { image } from "gpui-kit";\nimport { shared } from "herdr";\n\n'
    selector = data["selector"].replace("\r\n", "\n")
    selector = selector.replace("function animalIndex(address) {", """function animalIndex(address) {
  const assigned = shared("night-desk.animals")?.[address];
  if (Number.isInteger(assigned) && assigned >= 0 && assigned < ANIMAL_COUNT) return assigned;""", 1)
    module += f"const ANIMAL_COUNT = {len(faces)};\n\n{selector}\n\n"
    module += """export function portrait(address, size) {
  return image(`mods/night-desk-activity/portraits/${animalIndex(address)}.png`).size(size).flex_none();
}
"""
    for name in ("night-desk-pane", "night-desk-spaces"):
        (mods / name / "portrait.js").write_text("// Use the office's assignment. The address is a fallback during startup.\n" + module, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
