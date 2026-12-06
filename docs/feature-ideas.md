# Feature ideas

Ideas for Dohrao, ranked by how well they fit the people using it: friends and family studying Portuguese, mostly on their phones, with the admin handing out decks. First written 2026-12-05; updated 2026-12-06.

## Done

- **Daily reminders.** A push nudge at a time each person picks when cards are waiting, and one more later if they haven't studied, in English, Urdu or Roman Urdu. Live since 2026-12-06. Still to do: test on a real Android phone and an iPhone added to the Home Screen, and have a native reader check the Urdu.

## Most worth building

1. **Report a problem with a card.** People can't edit a deck they were given, so when they spot a typo, a bad translation or a wrong Urdu line, they have no way to say so. A small "Report" button on the study screen would send the card and a note to a list on the Admin screen. The admin fixes it in the card editor and everyone gets the fix.
2. **More on the admin's Progress page.** The page already exists (streaks, days studied, cards learned, and now reminders on or off). It could add, per given deck, how many cards are overdue, retention, and how far through the reserve each person is, so the admin can see who has stopped and who is swamped. Worth deciding whether people should agree to being shown this.
3. **Opening the app with no signal.** Answers given offline are already kept and sent later, but the app itself won't load without the server. The service worker added for reminders could also cache the app and today's cards, so it opens in a queue with no signal.
4. **Suspend, bury and leeches.** Anki users expect these and Dohrao has none. An Anki import currently drops suspended cards. Leech detection would mark a card forgotten many times (Anki uses 8 lapses) and set it aside for rewording. Fits "trust through fidelity" in PRODUCT.md.

## Good for the subjects studied

5. **Type the answer.** Type the Portuguese and see the mistakes highlighted. Helps with spelling and accents (ã, ç, é) far more than flipping the card.
6. **Cloze deletions.** "The Jacobian maps {{joint velocities}} to {{twist}}" makes several cards from one sentence. Suits robotics and physics material better than front and back pairs.
7. **Image occlusion.** Hide labels on a diagram from lecture slides and recall them one at a time. Fits the slides-to-flashcards workflow.

## Smaller

8. **Export a deck as `.apkg`.** Today there is only the JSON backup. A way back to Anki builds trust.
9. **A due count on the app icon.** The Badging API shows the number on an installed app's icon. Left out of the reminders work; support on Android depends on the launcher.
10. **Pronunciation practice.** The browser listens to someone say the Portuguese and checks it. Browser speech recognition varies a lot between devices, so this is the most experimental idea here.
