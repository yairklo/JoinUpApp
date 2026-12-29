import type { Browser, Page } from "@playwright/test";
import { setupClerkTestingToken } from "@clerk/testing/playwright";
import { loadFixture } from "../support/fixture";
import { expect, signIn, test } from "../support/auth";

async function openAs(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await setupClerkTestingToken({ page });
  await signIn(page, email);
  return page;
}

async function openRoom(page: Page, room: string) {
  await page.goto(room);
  await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-connected", "true");
}

async function unreadIn(page: Page, chatId: string) {
  await page.goto("/chats");
  await page.getByRole("tab", { name: "משחקים" }).click();
  return page.getByTestId(`chat-row-${chatId}`);
}

test("group chat: send, edit and delete reach the others live, and unread is per reader", async ({ browser }) => {
  const seed = loadFixture();
  const chatId = seed.chats.group.id;
  const room = `/chat/${chatId}`;
  const [sender, reader, away] = await Promise.all([
    openAs(browser, seed.users.adultA.email),
    openAs(browser, seed.users.minorC.email),
    openAs(browser, seed.users.organizerO.email),
  ]);
  const bubble = (page: Page, text: string) => page.getByTestId("message-bubble").filter({ hasText: text });

  await openRoom(sender, room);
  await openRoom(reader, room);
  const awayRow = await unreadIn(away, chatId);
  await expect(awayRow).toBeVisible();
  const before = Number(await awayRow.getAttribute("data-unread"));

  const compose = async (text: string) => {
    await sender.getByTestId("chat-input").fill(text);
    await sender.getByTestId("chat-send").click();
  };
  const act = async (text: string, action: "edit-message" | "delete-message") => {
    await bubble(sender, text).hover();
    await bubble(sender, text).getByTestId("message-actions").click();
    await sender.getByTestId(action).click();
  };

  await compose("הודעה ראשונה לבדיקה");
  await expect(bubble(reader, "הודעה ראשונה לבדיקה")).toBeVisible();
  await expect(awayRow).toHaveAttribute("data-unread", String(before + 1));

  await act("הודעה ראשונה לבדיקה", "edit-message");
  await compose("הודעה אחרי עריכה");
  await expect(bubble(reader, "הודעה אחרי עריכה")).toBeVisible();
  await expect(bubble(reader, "הודעה ראשונה לבדיקה")).toHaveCount(0);

  // The reader has the room open, so it is read for them. That must not clear it for anyone else.
  const readerRow = await unreadIn(reader, chatId);
  await expect(readerRow).toHaveAttribute("data-unread", "0");
  await away.reload();
  await away.getByRole("tab", { name: "משחקים" }).click();
  await expect(awayRow).toHaveAttribute("data-unread", String(before + 1));

  await openRoom(reader, room);
  await act("הודעה אחרי עריכה", "delete-message");
  await expect(bubble(reader, "הודעה אחרי עריכה")).toHaveCount(0);
  await expect(reader.getByText("הודעה זו נמחקה").first()).toBeVisible();

  // Once the third member opens the room, their own badge clears and stays cleared.
  await openRoom(away, room);
  await expect(away.getByText("הודעה זו נמחקה").first()).toBeVisible();
  await expect(await unreadIn(away, chatId)).toHaveAttribute("data-unread", "0");
});
