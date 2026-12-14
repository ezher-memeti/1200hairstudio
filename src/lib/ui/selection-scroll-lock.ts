type SavedStyle = { element: HTMLElement; property: string; before: string; priority: string; applied: string };
type DocumentLock = { count: number; x: number; y: number; path: string; styles: SavedStyle[] };
type ContainerLock = { count: number; top: number; left: number; styles: SavedStyle[] };

const documents = new WeakMap<Document, DocumentLock>();
const containers = new WeakMap<HTMLElement, ContainerLock>();

function ownStyle(element: HTMLElement, property: string, applied: string): SavedStyle {
  const before = element.style.getPropertyValue(property);
  const priority = element.style.getPropertyPriority(property);
  element.style.setProperty(property, applied);
  return { element, property, before, priority, applied };
}

function restore(styles: SavedStyle[]) {
  for (const { element, property, before, priority, applied } of styles.slice().reverse()) {
    // Another overlay may have released or changed its lock in the meantime.
    if (element.style.getPropertyValue(property) !== applied) continue;
    if (before) element.style.setProperty(property, before, priority);
    else element.style.removeProperty(property);
  }
}

export function lockSelectionScroll(trigger: HTMLElement) {
  const doc = trigger.ownerDocument;
  const win = doc.defaultView!;
  let lock = documents.get(doc);
  if (!lock) {
    const { scrollX: x, scrollY: y } = win;
    const { body, documentElement: html } = doc;
    const gap = Math.max(0, win.innerWidth - html.clientWidth);
    const styles = [
      ownStyle(html, "scroll-behavior", "auto"),
      ownStyle(html, "overflow-x", "hidden"),
      ownStyle(html, "overflow-y", "hidden"),
      ownStyle(body, "position", "fixed"),
      ownStyle(body, "top", `${-y}px`),
      ownStyle(body, "left", `${-x}px`),
      ownStyle(body, "width", "100%"),
      ownStyle(body, "overflow-x", "hidden"),
      ownStyle(body, "overflow-y", "hidden"),
    ];
    if (gap) styles.push(ownStyle(body, "padding-right", `${parseFloat(win.getComputedStyle(body).paddingRight) + gap}px`));
    lock = { count: 0, x, y, path: win.location.pathname, styles };
    documents.set(doc, lock);
  }
  lock.count++;

  const parents: HTMLElement[] = [];
  for (let parent = trigger.parentElement; parent && parent !== doc.body; parent = parent.parentElement) {
    if (!/auto|scroll|hidden/.test(win.getComputedStyle(parent).overflowY)) continue;
    let owner = containers.get(parent);
    if (!owner) {
      owner = {
        count: 0, top: parent.scrollTop, left: parent.scrollLeft,
        styles: [ownStyle(parent, "overflow-y", "hidden")],
      };
      containers.set(parent, owner);
    }
    owner.count++;
    parents.push(parent);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const parent of parents) {
      const owner = containers.get(parent);
      if (!owner || --owner.count) continue;
      restore(owner.styles);
      parent.scrollTop = owner.top;
      parent.scrollLeft = owner.left;
      containers.delete(parent);
    }
    const current = documents.get(doc);
    if (!current || --current.count) return;
    restore(current.styles.filter(style => style.property !== "scroll-behavior"));
    if (win.location.pathname === current.path) {
      win.scrollTo({ left: current.x, top: current.y, behavior: "instant" });
    }
    restore(current.styles.filter(style => style.property === "scroll-behavior"));
    documents.delete(doc);
  };
}
