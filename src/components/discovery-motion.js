"use strict";

const transitions = new WeakMap();

function canAnimate(element) {
  return element.animate && !element.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function transitionDiscovery(body, direction, update) {
  transitions.get(body)?.();
  if (!direction || !body.cloneNode || !canAnimate(body)) { update(); return false; }
  const viewport = body.parentElement;
  const height = body.getBoundingClientRect().height;
  const outgoing = body.cloneNode(true);
  outgoing.classList.add("pnx-discovery-exiting");
  outgoing.setAttribute("aria-hidden", "true");
  outgoing.removeAttribute("aria-live");
  outgoing.inert = true;
  viewport.appendChild(outgoing);
  update();
  const distance = Math.min(140, Math.max(52, viewport.clientWidth * 0.18));
  const timing = { duration: 300, easing: "cubic-bezier(0.32, 0.72, 0, 1)" };
  const animations = [
    outgoing.animate([{ transform: "translateX(0) scale(1)", opacity: 1 },
      { transform: `translateX(${-distance * direction}px) scale(0.975)`, opacity: 0 }], timing),
    body.animate([{ transform: `translateX(${distance * direction}px) scale(0.975)`, opacity: 0.25 },
      { transform: "translateX(0) scale(1)", opacity: 1 }], timing),
  ];
  const nextHeight = body.getBoundingClientRect().height;
  if (Math.abs(height - nextHeight) > 1) animations.push(viewport.animate([{ height: `${height}px` }, { height: `${nextHeight}px` }], timing));
  const clean = () => {
    outgoing.remove();
    for (const animation of animations) animation.cancel();
    if (transitions.get(body) === clean) transitions.delete(body);
  };
  transitions.set(body, clean);
  Promise.all(animations.map(animation => animation.finished)).then(clean, clean);
  return true;
}

module.exports = { transitionDiscovery };
