(async () => {
  const status = document.createElement("div");
  status.id = "catalogLoadingStatus";
  status.setAttribute("role", "status");
  status.textContent = "Loading component catalog…";
  status.style.cssText = "position:fixed;inset:auto 16px 16px auto;z-index:9999;padding:10px 14px;border-radius:8px;background:#172334;color:#fff;font:14px system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.25)";
  document.body.appendChild(status);

  try {
    if (!("DecompressionStream" in window)) {
      throw new Error("This browser does not support gzip decompression. Please use a current Chrome, Edge, Firefox or Safari version.");
    }
    const encoded = window.SGD_CATALOG_GZIP_B64;
    if (!encoded) throw new Error("Catalog data payload is missing.");

    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);

    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    const catalogScript = await new Response(stream).text();
    (0, eval)(catalogScript);

    delete window.SGD_CATALOG_GZIP_B64;
    status.remove();

    const app = document.createElement("script");
    app.src = "app.js";
    app.onerror = () => { throw new Error("Application script failed to load."); };
    document.body.appendChild(app);
  } catch (error) {
    console.error(error);
    status.textContent = `Catalog loading failed: ${error.message}`;
    status.style.background = "#7f1d1d";
  }
})();
