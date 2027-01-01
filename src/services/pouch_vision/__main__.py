import uvicorn

if __name__ == "__main__":
    uvicorn.run(
        "src.services.pouch_vision.app:app",
        host="127.0.0.1",
        port=18790,
        workers=1,
        proxy_headers=False,
        access_log=False,  # Never log the page token in query strings.
        log_level="warning",
    )
