// Exercise the parser through Jest's real jsdom environment, including its tree adapter.
describe('jsdom HTML parsing', () => {
  test('round-trips a document title through full-document and fragment parsing', () => {
    const html = '<p>Caf&eacute; &amp; Travel &#x1F4C1; &lt;2026&gt;</p>';
    const parsed = new window.DOMParser().parseFromString(html, 'text/html');
    const title = 'Café & Travel 📁 <2026>';
    expect(parsed.body.textContent).toBe(title);

    const template = document.createElement('template');
    template.innerHTML = parsed.body.innerHTML;
    expect(template.content.firstElementChild.textContent).toBe(title);
    expect(template.innerHTML).toBe('<p>Café &amp; Travel 📁 &lt;2026&gt;</p>');
  });

  test('replaces an invalid character reference without losing the next file name', () => {
    const list = document.createElement('ul');
    list.innerHTML = '<li>Draft&#xD800;.txt</li><li>Notes.pdf</li>';

    expect(Array.from(list.children, (item) => item.textContent)).toEqual([
      'Draft\uFFFD.txt',
      'Notes.pdf'
    ]);
  });
});
