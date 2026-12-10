// The postMessage way: the object arrives as a copy, and a small answer goes back.
self.onmessage = (event) => {
  self.postMessage(event.data.count);
};
