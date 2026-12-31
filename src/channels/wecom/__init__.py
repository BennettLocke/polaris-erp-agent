"""Standalone WeCom entry point."""

import os


async def run():
    from src.core.agent import Agent

    from .bot import Bot
    from .groups import configured
    from .pusher import serve
    from .ws_client import Client

    bot_id = os.getenv("WECOM_BOT_ID", "").strip()
    secret = os.getenv("WECOM_BOT_SECRET", "").strip()
    if not bot_id or not secret:
        raise RuntimeError("Missing WECOM_BOT_ID or WECOM_BOT_SECRET")
    configured()
    client = Client(bot_id, secret)
    bot = Bot(client, Agent())
    client.on_status = bot.report_status
    bot.report_status(ws_connected=False, status="starting")
    async with await serve(client):
        await client.run(bot.on_frame)
