const CACHE_NAME = "smart-ems-v74";

const APP_FILES = [
    "./",
    "./index.html",
    "./manifest.json?v=3",
    "./icons/samsung-ecg-192.png",
    "./icons/samsung-ecg-512.png",
    "./radiation-institutions.js",
    "./outreach-live.js?v=4",
    "./dispatch.js?v=10",
    "./dispatch.css?v=7",
    "./ems-blue.css?v=41"
];

self.addEventListener("install", function(event) {

    event.waitUntil(

        caches.open(CACHE_NAME)
        .then(function(cache) {

            return cache.addAll(APP_FILES);

        })

    );

    self.skipWaiting();

});


self.addEventListener("activate", function(event) {

    event.waitUntil(

        caches.keys()
        .then(function(keys) {

            return Promise.all(

                keys
                .filter(function(key) {

                    return key !== CACHE_NAME;

                })
                .map(function(key) {

                    return caches.delete(key);

                })

            );

        })

    );

    self.clients.claim();

});


self.addEventListener("fetch", function(event) {

    if (event.request.method !== "GET" || event.request.cache === "no-store") {
        return;
    }

    event.respondWith(

        fetch(event.request)

        .then(function(response) {

            const copy = response.clone();

            caches.open(CACHE_NAME)
            .then(function(cache) {

                cache.put(
                    event.request,
                    copy
                );

            });

            return response;

        })

        .catch(function() {

            return caches.match(
                event.request
            );

        })

    );

});