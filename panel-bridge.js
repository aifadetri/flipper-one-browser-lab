// Only the bundled, pinned FlipCTL templates load in this frame.
window.fetch = (input, options) => parent.flipperFetch(input, options);
flipperTabs = () => {};
const originalDraw = GreyBlitter.prototype.draw;
GreyBlitter.prototype.draw = function (...args) {
  parent.flipperFrame();
  return originalDraw.apply(this, args);
};
