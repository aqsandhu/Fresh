// Journey 5 — Info & Blog: the office writes an offer in Urdu, checks the
// preview, publishes it, and puts it on the app widget; a customer finds it on
// the website; taken down, it is gone from the list and from the widget.
import { expect, test } from '@playwright/test';
import { adminSignIn } from './adminSignIn';
import { WEBSITE, apiGet } from './env';

test('an offer: written, previewed, published, on the widget, read by a customer, taken down', async ({ page, browser }) => {
  const tag = Date.now().toString(36);
  const title = `آزمائشی پیشکش ${tag}`;
  const slug = `test-offer-${tag}`;
  const city = ((await apiGet('/site-settings/cities')).data as any[]).find((c) => c.name === 'Gujrat');
  const widget = async () => (await apiGet(`/site-settings/app-widget?city_id=${city.id}`)).data;

  await adminSignIn(page);
  await page.getByRole('link', { name: 'Info & Blog' }).click();
  await page.getByRole('button', { name: 'New post' }).click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByRole('button', { name: 'Publish' })).toBeDisabled();
  await editor.getByLabel(/^Title/).fill(title);
  await editor.getByLabel('Text', { exact: true }).fill('## شرائط\n\nیہ صرف **آزمائش** ہے۔\n\n- پہلی بات\n- دوسری بات\n\n[سب اشیاء](/products)');
  await editor.getByLabel(/^Web address/).fill(slug);
  await editor.getByRole('button', { name: 'Preview' }).click();
  await expect(editor.getByTestId('article-preview').getByRole('heading', { name: 'شرائط' })).toBeVisible();
  await editor.getByRole('button', { name: 'Publish' }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();

  // On the widget: choosing the post fills in its title.
  await page.getByRole('tab', { name: 'App widget' }).click();
  await page.getByLabel('Offer or information it opens').selectOption({ label: `Offer: ${title}` });
  await expect(page.getByLabel('Line in Urdu')).toHaveValue(title);
  await page.getByRole('button', { name: 'Save widget' }).click();
  await expect(page.getByText('Widget saved')).toBeVisible();
  expect(await widget()).toMatchObject({ message_ur: title, link: { slug } });

  // The customer.
  const customer = await (await browser.newContext()).newPage();
  await customer.addInitScript(([id, name]: string[]) => {
    localStorage.setItem('website_selected_city_id', id);
    localStorage.setItem('website_selected_city_name', name);
  }, [city.id, city.name]);
  await customer.goto(`${WEBSITE}/blog`);
  await customer.getByRole('link', { name: new RegExp(title) }).first().click();
  await expect(customer).toHaveURL(new RegExp(`/blog/${slug}$`));
  await expect(customer.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(customer.locator('article strong, main strong').filter({ hasText: 'آزمائش' }).first()).toBeVisible();
  await customer.getByRole('link', { name: 'سب اشیاء' }).click();
  await expect(customer).toHaveURL(/\/products/);

  // Taken down: the list and the widget drop it at once.
  await page.getByRole('tab', { name: 'Posts' }).click();
  await page.getByRole('listitem').filter({ hasText: title }).getByRole('button', { name: 'Edit' }).click();
  await editor.getByRole('button', { name: 'Take off website and app' }).click();
  await expect(editor).toBeHidden();
  expect((await widget()).link).toBeNull();
  await customer.goto(`${WEBSITE}/blog`);
  await expect(customer.getByRole('link', { name: new RegExp(title) })).toHaveCount(0);
});
