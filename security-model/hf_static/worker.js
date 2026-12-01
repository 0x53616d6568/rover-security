"use strict";
importScripts("engine.js");
let modelPromise;
self.onmessage = async (event) => {
  try {
    modelPromise ||= fetch("model.json").then((r) => { if (!r.ok) throw Error("Could not load the model"); return r.json(); });
    const model = await modelPromise;
    const result = RoverXEngine.analyze(model, event.data.text);
    self.postMessage({ ...result, csv: RoverXEngine.resultsCSV(result.records) });
  } catch (error) { self.postMessage({ error: error.message }); }
};
