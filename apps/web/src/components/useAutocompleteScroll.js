import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';

/** Preserve both the popup list and page position across multi-select option rerenders. */
export function useAutocompleteScroll(value) {
  const listboxRef = useRef(null);
  const scrollTopRef = useRef(0);
  const pagePositionRef = useRef({ left: 0, top: 0 });
  const setListboxRef = useCallback((element) => {
    listboxRef.current = element;
  }, []);
  const rememberScroll = useCallback((event) => {
    scrollTopRef.current = event.currentTarget.scrollTop;
    pagePositionRef.current = { left: window.scrollX, top: window.scrollY };
  }, []);
  const slotProps = useMemo(
    () => ({
      listbox: {
        ref: setListboxRef,
        onPointerDownCapture: rememberScroll,
        onMouseDownCapture: rememberScroll,
        onClickCapture: rememberScroll,
        onScroll: rememberScroll
      }
    }),
    [rememberScroll, setListboxRef]
  );

  useLayoutEffect(() => {
    const frameIds = [];
    const timerIds = [];
    const restorePosition = () => {
      if (listboxRef.current) listboxRef.current.scrollTop = scrollTopRef.current;
      window.scrollTo(pagePositionRef.current.left, pagePositionRef.current.top);
    };

    restorePosition();
    frameIds.push(window.requestAnimationFrame(restorePosition));
    timerIds.push(window.setTimeout(restorePosition, 80));

    return () => {
      frameIds.forEach((frameId) => window.cancelAnimationFrame(frameId));
      timerIds.forEach((timerId) => window.clearTimeout(timerId));
    };
  }, [value]);

  return slotProps;
}
