/**
 * What a person reads in an element: its text, less the stylesheet a drawing carries inside its
 * SVG. A Bot's face animates with a `<style>` of its own, and `textContent` would read it aloud.
 */
export function readText(element: Element | null | undefined): string {
  if (!element) return "";
  const copy = element.cloneNode(true) as Element;
  for (const style of copy.querySelectorAll("style")) style.remove();
  return copy.textContent ?? "";
}
