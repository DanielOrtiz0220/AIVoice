/**
 * Per-pane auto-follow (AIV-19 Task 10).
 *
 * Each pane body scrolls independently and stays PINNED to the bottom while
 * "following" (the mockups' "↓ following" chip). Scrolling UP disengages;
 * scrolling back to the bottom re-engages. New content only auto-scrolls
 * while following.
 *
 * Usage:
 *   const follow = useAutoFollow<HTMLDivElement>(pane.lines.length);
 *   <div ref={follow.ref} onScroll={follow.onScroll}>…</div>
 *   {follow.following && <span className="auto-follow">↓ following</span>}
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Within this many px of the bottom still counts as "at the bottom". */
const BOTTOM_EPSILON_PX = 4;

export interface AutoFollow<T extends HTMLElement> {
  ref: (node: T | null) => void;
  onScroll: () => void;
  following: boolean;
}

function isAtBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_EPSILON_PX;
}

export function useAutoFollow<T extends HTMLElement>(contentKey: unknown): AutoFollow<T> {
  const nodeRef = useRef<T | null>(null);
  const followingRef = useRef(true);
  const [following, setFollowing] = useState(true);

  const setFollow = useCallback((value: boolean) => {
    followingRef.current = value;
    setFollowing(value);
  }, []);

  const pinToBottom = useCallback(() => {
    const el = nodeRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const ref = useCallback(
    (node: T | null) => {
      nodeRef.current = node;
      if (node && followingRef.current) pinToBottom();
    },
    [pinToBottom],
  );

  const onScroll = useCallback(() => {
    const el = nodeRef.current;
    if (!el) return;
    const atBottom = isAtBottom(el);
    if (followingRef.current && !atBottom) {
      setFollow(false); // user scrolled up → disengage
    } else if (!followingRef.current && atBottom) {
      setFollow(true); // user returned to the bottom → re-engage
    }
  }, [setFollow]);

  // New content while following → stay pinned to the bottom.
  useLayoutEffect(() => {
    if (followingRef.current) pinToBottom();
  }, [contentKey, pinToBottom]);

  return { ref, onScroll, following };
}
