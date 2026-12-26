import {
  compositeTuiLine,
  isViewportTUI,
  Text,
  truncateToWidth,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";

type Rect = { x: number; y: number; width: number; height: number };
type LayoutBox = {
  component: Component;
  rect: Rect;
  clip: Rect;
  children: LayoutBox[];
  scrollView?: { isScrollbarVisible: boolean };
  scrollContentLines?: readonly string[];
};
type LayoutFrame = { root: LayoutBox; primaryScrollView?: unknown };
type SelectionTUI = TUI & { hasActiveSelection(): boolean };
type Compositor = (this: SelectionTUI, screen: string[], layout: LayoutFrame, width: number) => string[];
type CachedChildLines = {
  width: number;
  children: readonly Component[];
  entries: readonly ({ kind: "lines"; lines: readonly string[] } | { kind: "nested"; childLines: CachedChildLines })[];
  height: number;
};
type CachedContainer = { childLines?: CachedChildLines };
type ToolRange = {
  start: number;
  end: number;
  imageStart?: number;
  summary: Text;
};

function findScrollBox(box: LayoutBox, scrollView: unknown): LayoutBox | undefined {
  if (box.scrollView === scrollView) {
    return box;
  }
  for (const child of box.children) {
    const found = findScrollBox(child, scrollView);
    if (found) {
      return found;
    }
  }
  return undefined;
}

export function renderStickySummary(summary: Text, width: number): string[] {
  const lines = summary.render(width);
  const result = lines.slice(0, 3);
  if (lines.length > 3) {
    result[2] = truncateToWidth(result[2], Math.max(0, width - 1), "") + "…";
  }
  return result;
}

export class StickyHeaders {
  private readonly summaries = new WeakMap<Component, Text>();
  private release?: () => void;
  private warned = false;
  private cachedLines?: readonly string[];
  private ranges: ToolRange[] = [];

  register(component: Component, summary: Text): void {
    this.summaries.set(component, summary);
  }

  mount(tui: TUI, unavailable: () => void): void {
    if (this.release || !isViewportTUI(tui) || this.warned) {
      return;
    }

    // shortcut: Pi 1.11.0 private compositor and caches, replace when Pi exposes a sticky-header API.
    const prototype = Object.getPrototypeOf(tui) as { compositeScrollToEndIndicator?: Compositor };
    const original = prototype.compositeScrollToEndIndicator;
    if (typeof original !== "function" || typeof (tui as Partial<SelectionTUI>).hasActiveSelection !== "function") {
      this.warned = true;
      unavailable();
      return;
    }

    const headers = this;
    const terminal = tui.terminal;
    let active = true;
    const wrapper: Compositor = function (screen, layout, width) {
      if (active && this.terminal === terminal) {
        try {
          if (!this.hasActiveSelection()) {
            screen = headers.paint(screen, layout, width);
          }
        } catch {
          active = false;
          headers.warned = true;
          unavailable();
        }
      }
      return original.call(this, screen, layout, width);
    };

    try {
      prototype.compositeScrollToEndIndicator = wrapper;
    } catch {
      this.warned = true;
      unavailable();
      return;
    }
    this.release = () => {
      active = false;
      if (prototype.compositeScrollToEndIndicator === wrapper) {
        prototype.compositeScrollToEndIndicator = original;
      }
      tui.requestRender();
    };
  }

  dispose(): void {
    this.release?.();
    this.release = undefined;
    this.cachedLines = undefined;
    this.ranges = [];
  }

  private collectRanges(component: Component, width: number, top: number, height: number): void {
    const tool = component as Component & {
      callRendererComponent?: Component;
      selfRenderHeight?: number;
      imageComponents?: Component[];
    };
    const summary = tool.callRendererComponent && this.summaries.get(tool.callRendererComponent);
    if (summary) {
      if (typeof tool.selfRenderHeight !== "number" || !Array.isArray(tool.imageComponents)) {
        throw new Error("Unsupported Pi tool layout");
      }
      this.ranges.push({
        start: top + 2,
        end: top + height,
        imageStart: tool.imageComponents.length ? top + 1 + tool.selfRenderHeight : undefined,
        summary,
      });
      return;
    }

    const cached = (component as CachedContainer).childLines;
    if (!cached) {
      return;
    }
    // Padded components have different inner dimensions; their outer height is already accounted for.
    if (cached.width !== width || cached.height !== height) {
      return;
    }
    if (cached.children.length !== cached.entries.length) {
      throw new Error("Unsupported Pi container cache");
    }
    for (let i = 0; i < cached.children.length; i++) {
      const entry = cached.entries[i];
      const height = entry.kind === "lines" ? entry.lines.length : entry.childLines.height;
      this.collectRanges(cached.children[i], width, top, height);
      top += height;
    }
  }

  private paint(screen: string[], layout: LayoutFrame, width: number): string[] {
    if (!layout.primaryScrollView) {
      return screen;
    }
    const box = findScrollBox(layout.root, layout.primaryScrollView);
    if (!box || !box.children[0] || !box.scrollContentLines) {
      throw new Error("Unsupported Pi scroll layout");
    }
    const content = box.children[0];
    if (this.cachedLines !== box.scrollContentLines) {
      if (!(content.component as CachedContainer).childLines) {
        throw new Error("Unsupported Pi document cache");
      }
      this.ranges = [];
      this.collectRanges(content.component, content.rect.width, 0, content.rect.height);
      this.cachedLines = box.scrollContentLines;
    }

    const top = box.clip.y;
    const left = Math.max(box.clip.x, content.rect.x);
    const right = Math.min(
      box.clip.x + box.clip.width,
      content.rect.x + content.rect.width,
      box.rect.x + box.rect.width - (box.scrollView?.isScrollbarVisible ? 1 : 0),
    );
    const availableWidth = right - left;
    if (availableWidth < 1) {
      return screen;
    }
    const range = this.ranges.find((range) => content.rect.y + range.start < top && content.rect.y + range.end > top);
    if (!range) {
      return screen;
    }
    const summary = renderStickySummary(range.summary, availableWidth);
    if (box.clip.height < summary.length) {
      return screen;
    }
    const bottom = content.rect.y + range.end;
    const y = Math.min(top, bottom - summary.length);
    const paintBottom = Math.min(y + summary.length, top + box.clip.height);
    if (range.imageStart !== undefined && content.rect.y + range.imageStart < paintBottom) {
      return screen;
    }

    const result = [...screen];
    for (let i = 0; i < summary.length; i++) {
      const row = y + i;
      if (row >= top && row < top + box.clip.height) {
        result[row] = compositeTuiLine(result[row] ?? "", summary[i], left, availableWidth, width);
      }
    }
    return result;
  }
}
