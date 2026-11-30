// Only the bundled, pinned FlipCTL templates load in this frame.
window.fetch = (input, options) => parent.flipperFetch(input, options);
flipperTabs = () => {};
const originalDraw = GreyBlitter.prototype.draw;
GreyBlitter.prototype.draw = function (...args) {
  parent.flipperFrame();
  return originalDraw.apply(this, args);
};
for(const event of ['dragover','drop']){
  window.addEventListener(event,e=>{
    if(!e.dataTransfer?.types.includes('Files'))return;
    e.preventDefault();
    if(event==='drop')parent.flipperDrop(e.dataTransfer.files);
  });
}
if(parent.flipperHardwareStream){
  flipperStream=parent.flipperHardwareStream;
  flipperSend=parent.flipperHardwareKey;
}
