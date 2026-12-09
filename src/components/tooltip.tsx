"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

type TipApi = { show: (e: React.MouseEvent, content: ReactNode) => void; move: (e: React.MouseEvent) => void; hide: () => void };
const TipContext = createContext<TipApi | null>(null);

export function TooltipProvider({ children }: { children: ReactNode }) {
  const [content, setContent] = useState<ReactNode>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const ref = useRef<HTMLDivElement>(null);
  const place = (e: React.MouseEvent) => {
    const w = ref.current?.offsetWidth || 200;
    setPos({ x: Math.min(e.clientX + 14, window.innerWidth - w - 10), y: e.clientY + 14 });
  };
  const api: TipApi = {
    show: (e, c) => { setContent(c); place(e); },
    move: place,
    hide: () => setContent(null),
  };
  return (
    <TipContext.Provider value={api}>
      {children}
      <div ref={ref} className="tip" style={{ left: pos.x, top: pos.y, opacity: content ? 1 : 0 }}>{content}</div>
    </TipContext.Provider>
  );
}

/** Spread onto any element (HTML or SVG) to give it a hover tooltip. */
export function useTip() {
  const api = useContext(TipContext)!;
  return useCallback((content: ReactNode) => ({
    onMouseEnter: (e: React.MouseEvent) => api.show(e, content),
    onMouseMove: (e: React.MouseEvent) => api.move(e),
    onMouseLeave: () => api.hide(),
  }), [api]);
}

/** Width of an element, kept current with a ResizeObserver (for SVG charts that draw in pixels). */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.floor(entry.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}
