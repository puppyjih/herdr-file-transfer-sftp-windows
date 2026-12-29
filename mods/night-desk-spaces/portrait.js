// Use the office's assignment. The address is a fallback during startup.
import { image } from "gpui-kit";
import { shared } from "herdr";

const ANIMAL_COUNT = 8;

function animalIndex(address) {
  const assigned = shared("night-desk.animals")?.[address];
  if (Number.isInteger(assigned) && assigned >= 0 && assigned < ANIMAL_COUNT) return assigned;
  const terminal = address.match(/(?:^|:)t([\da-z]+)$/i);
  if (terminal) return parseInt(terminal[1], 36) % ANIMAL_COUNT;
  let hash = 0;
  for (const char of address) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return hash % ANIMAL_COUNT;
}

export function portrait(address, size) {
  return image(`mods/night-desk-activity/portraits/${animalIndex(address)}.png`).size(size).flex_none();
}
