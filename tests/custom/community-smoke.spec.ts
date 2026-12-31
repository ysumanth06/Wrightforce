import { test, expect } from '../../fixtures/sf-fixtures';
import { CommunityPage } from '../../page-objects/CommunityPage';

/**
 * Set COMMUNITY_URL in .env or add communityUrl on the persona in personas.json.
 * Uses password auth only if you implement login in your org (many sites use SSO — skip then).
 */
test.describe('Experience Cloud smoke', () => {
  test('community base URL responds (unauthenticated)', async ({ page }) => {
    const url = process.env.COMMUNITY_URL || '';
    // qa-allow-skip: optional Experience Cloud smoke test when COMMUNITY_URL is unset
    test.skip(!url, 'Set COMMUNITY_URL in .env (e.g. https://mydomain--sandbox.my.site.com/partner)');
    const community = new CommunityPage(page);
    await community.gotoCommunityPath(url, '/');
    const title = await page.title();
    expect(title.length).toBeGreaterThan(0);
  });
});
