# Messaging readiness

Feature flag `feature_flag_001` was enabled in development and disabled in production at review time. The web, iOS and Android changes are local. The development Firestore rules for chat reads, sends, receipts, role checks and message documents matched the corresponding local blocks. No deployment or live role change was made.

## Using the company inbox

Open **Messages → Company inbox**. Select **Unanswered** to find client threads awaiting a company response. Search can match the original participants or the latest message. Open a thread and send a normal reply. The company identity and the actual sender are recorded. The original participants stay the same.

| Access | Behavior |
| --- | --- |
| Participant | Can read and answer their own conversations while messaging is enabled. |
| Company role with permission 300 | Can read and reply as the company in company-visible threads, including those they did not join. |
| Company member without 300 | Cannot use the company-wide inbox or fetch unrelated company threads. |
| New Owner role | Includes 300 after the updated company creation function is deployed. Existing roles need an explicit grant. |

The dedicated queue shows external, single-company conversations. The wider permission still covers company-visible internal and business-to-business threads in Messages. Grant it only to staff trusted with that access. A role name alone does not grant access.

## What determines unanswered status

A client send places the company ID in `companyIdsWhoHaveNotRead`. Opening the conversation updates the individual's receipt. A company reply replaces the targets in the same write as the new message. Another client response puts the conversation back in the queue. This tracks the last responding side. It does not assign a responder, lock a thread or prevent two staff members from replying at once. Older records lacking the company target may need review before relying on the count.

## Verification and remaining work

- Web passed nine targeted suites covering 110 tests, including direct URL access, queue filtering and company search. Company search covers connected, saved and service-request companies.
- The local Firestore emulator passed 20 tests, including permission denial, flag enforcement, nonparticipant replies, receipt isolation and unchanged participant IDs.
- The iOS development app built and launched on iPhone 17 at sign-in. Android debug built and passed nine unit tests. An Android QA account opened existing iOS message history. Android's new-message picker currently starts teammate conversations. Staff can respond to existing client threads.
- Before release, use a linked development client, their technician, and a third user with 300 in the same company. Send from the client to the technician. Confirm the third user sees the thread under Unanswered after opening it. Reply on iOS and confirm the client sees the company reply on web. Send another client message, reply on Android with a reviewer account and confirm both other platforms update. Repeat with 300 removed and verify that unrelated threads are unavailable. Verify alert delivery and deep links on each device.
- Confirm role assignments for existing companies and inspect legacy thread coverage before rollout. Keep the production flag off until the signed-in checks pass.
