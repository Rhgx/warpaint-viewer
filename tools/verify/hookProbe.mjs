import { createElement, isValidElement, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';

/** Runs hooks, or a component called as a function, in a real React root without a DOM. */
export function mountProbe(run, windowStub = {}) {
  vi.stubGlobal('window', { HTMLIFrameElement: class {}, ...windowStub });
  const ownerDocument = { nodeType: 9, addEventListener() {}, defaultView: window };
  const root = createRoot({ nodeType: 1, tagName: 'DIV', addEventListener() {}, ownerDocument });
  let result;
  const Probe = ({ options }) => {
    const value = run(options);
    useLayoutEffect(() => { result = value; });
    return null;
  };
  return {
    render: (options) => flushSync(() => root.render(createElement(Probe, { options }))),
    current: () => result,
    unmount: () => flushSync(() => root.unmount()),
  };
}

/** Every element in a returned tree that `matches` accepts. */
export function findElements(node, matches) {
  if (Array.isArray(node)) return node.flatMap((child) => findElements(child, matches));
  if (!isValidElement(node)) return [];
  return [...(matches(node) ? [node] : []), ...findElements(node.props.children, matches)];
}
