"""The platform's own outgoing mail (D-089, D-147).

Sign-up invites, manager escalations (R2), spend alerts, coach alerts and reminders, the coaching
digest and every outbox `platform_mail` job go through one sender: the DB platform SMTP mailbox
first (the owner console's Account view, Email section), then the legacy file mailer
(`email.json`). With neither, nothing is sent: `ready()` is False, `resolve()` is None and `send`
raises `NoMailbox`, so each caller reports "not sent" instead of claiming a send. Password reset,
one-time codes and the welcome email keep their own send code, which already goes DB-first."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from sotto_worker.adapters.email.smtp import Outgoing, SmtpAccount, send_mail
from sotto_worker.cloud.email import data as email_data
from sotto_worker.cloud.store import CloudStore
from sotto_worker.outbox import EmailMessage, EmailSender

Sender = Callable[[SmtpAccount, Outgoing], Awaitable[None]]


class NoMailbox(RuntimeError):
    """Neither the DB platform mailbox nor `email.json` is set up."""


@dataclass
class PlatformMailer:
    store: CloudStore
    file_mailer: EmailSender | None = None  # the legacy `email.json` mailer
    smtp_sender: Sender | None = None  # tests: a fake SMTP send
    provider: str = "platform"

    def ready(self) -> bool:
        return self._account() is not None or self.file_mailer is not None

    def resolve(self) -> EmailSender | None:
        """This sender when a mailbox exists, else None (for callers that take an optional one)."""
        return self if self.ready() else None

    async def send(self, message: EmailMessage, *, idempotency_key: str) -> None:
        key = idempotency_key[:60]
        account = self._account()
        if account is not None:
            await (self.smtp_sender or send_mail)(
                account,
                Outgoing(
                    to=(message.to,),
                    cc=(),
                    subject=message.subject,
                    text=message.text,
                    message_id_seed=key,
                ),
            )
        elif self.file_mailer is not None:
            await self.file_mailer.send(message, idempotency_key=key)
        else:
            raise NoMailbox("no platform mailbox is set up")

    def _account(self) -> SmtpAccount | None:
        return email_data.account(self.store, email_data.PLATFORM)
