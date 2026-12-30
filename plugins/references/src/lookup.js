function isbnKey(input) {
  const isbn = input.toUpperCase().replace(/[\s-]/g, "");
  const ten = /^\d{9}[\dX]$/.test(isbn);
  if (!ten && !/^97[89]\d{10}$/.test(isbn)) return;
  const sum = Array.from(isbn).reduce((n, c, i) => n + (c === "X" ? 10 : Number(c)) * (ten ? 10 - i : i % 2 ? 3 : 1), 0);
  return sum % (ten ? 11 : 10) === 0 ? isbn : null;
}

export async function lookup(input, signal, request = fetch) {
  const key = input.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*|isbn(?:-1[03])?:?\s*)/i, "");
  const isbn = isbnKey(key);
  if (!isbn && !/^10\.\d{4,9}\/\S+$/i.test(key)) throw Error("请输入有效的 DOI 或 ISBN");
  const url = isbn ? "https://openlibrary.org/api/books?format=json&jscmd=data&bibkeys=ISBN:" + isbn
    : "https://api.crossref.org/works/" + encodeURIComponent(key);
  const response = await request(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) throw Error("未查到文献或服务不可用，请手动填写");
  const data = await response.json();
  const record = isbn ? data["ISBN:" + isbn] : data.message;
  if (!record?.title?.length) throw Error("未找到匹配记录，请手动填写");
  if (isbn) return { type: "book", title: record.title, ISBN: isbn, author: record.authors?.map(a => ({literal:a.name})),
    publisher: record.publishers?.[0]?.name, "publisher-place": record.publish_places?.[0]?.name,
    issued: { "date-parts": [[record.publish_date?.match(/\d{4}/)?.[0]]] } };
  return { title: record.title[0], DOI: record.DOI || key, author: record.author, issued: record.issued,
    type: record.type === "journal-article" ? "article-journal" : record.type === "proceedings-article" ? "paper-conference" : "book",
    publisher: record.publisher, "container-title": record["container-title"]?.[0], volume: record.volume,
    issue: record.issue, page: record.page };
}
