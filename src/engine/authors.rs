//! A small, declarative author list. Values are plain text, never HTML markup.
use std::collections::{HashMap, HashSet};
use std::fmt::Write;

const MAX_BYTES: usize = 32 * 1024;
const MAX_ENTRIES: usize = 128;

pub(super) struct Author {
    pub name: String,
    affiliations: Vec<String>,
    email: Option<String>,
}

pub(super) struct Authors {
    pub people: Vec<Author>,
    pub affiliations: Vec<(String, String)>,
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphabetic())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn valid_email(value: &str) -> bool {
    let Some((local, domain)) = value.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && domain
            .rsplit_once('.')
            .is_some_and(|(name, suffix)| !name.is_empty() && !suffix.is_empty())
        && local
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._+-".contains(&byte))
        && domain
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte))
}

fn attributes(mut input: &str) -> Option<HashMap<&str, String>> {
    let mut attrs = HashMap::new();
    while !input.is_empty() {
        let rest = input.trim_start_matches([' ', '\t']);
        if rest.is_empty() {
            break;
        }
        if rest.len() == input.len() {
            return None;
        }
        let end = rest.find(|c: char| !c.is_ascii_alphabetic())?;
        let key = &rest[..end];
        let value = rest[end..]
            .trim_start_matches([' ', '\t'])
            .strip_prefix('=')?;
        let value = value.trim_start_matches([' ', '\t']);
        let quote = value.chars().next().filter(|c| matches!(c, '"' | '\''))?;
        let (raw, tail) = value[1..].split_once(quote)?;
        if key.is_empty() || raw.contains(['<', '>']) || raw.chars().any(char::is_control) {
            return None;
        }
        let value = super::paper_block::decode_entities(raw);
        if attrs.insert(key, value.trim().to_owned()).is_some() {
            return None;
        }
        input = tail;
    }
    Some(attrs)
}

pub(super) fn parse(body: &str) -> Option<Authors> {
    if body.len() > MAX_BYTES {
        return None;
    }
    let mut people = Vec::new();
    let mut affiliations = Vec::new();
    let mut ids = HashSet::new();
    for line in body.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let line = line.strip_suffix("/>")?;
        if let Some(entry) = line.strip_prefix("<author") {
            let mut attrs = attributes(entry)?;
            let name = attrs.remove("name").filter(|name| !name.is_empty())?;
            let email = attrs.remove("email");
            if !attrs.keys().all(|key| *key == "affiliations")
                || email.as_deref().is_some_and(|email| !valid_email(email))
                || people.len() >= MAX_ENTRIES
            {
                return None;
            }
            let mut used = HashSet::new();
            let affiliations = match attrs.remove("affiliations") {
                Some(labels) => labels
                    .split(',')
                    .map(str::trim)
                    .map(|id| (valid_id(id) && used.insert(id)).then(|| id.to_owned()))
                    .collect::<Option<Vec<_>>>()?,
                None => Vec::new(),
            };
            people.push(Author {
                name,
                affiliations,
                email,
            });
        } else if let Some(entry) = line.strip_prefix("<affiliation") {
            let mut attrs = attributes(entry)?;
            let id = attrs.remove("id").filter(|id| valid_id(id))?;
            let name = attrs.remove("name").filter(|name| !name.is_empty())?;
            if !attrs.is_empty() || !ids.insert(id.clone()) || affiliations.len() >= MAX_ENTRIES {
                return None;
            }
            affiliations.push((id, name));
        } else {
            return None;
        }
    }
    if people
        .iter()
        .flat_map(|person| &person.affiliations)
        .any(|id| !ids.contains(id))
    {
        return None;
    }
    Some(Authors {
        people,
        affiliations,
    })
}

pub(super) fn render(authors: &Authors) -> String {
    use super::document_html::escape_html;
    let mut html =
        String::from(r#"<section class="paper-author paper-authors" data-paper-authors="true">"#);
    let mut numbered = Vec::new();
    let mut numbers = HashMap::new();
    if !authors.people.is_empty() {
        html.push_str("<p>");
        for (index, person) in authors.people.iter().enumerate() {
            if index > 0 {
                html.push_str(", ");
            }
            html.push_str(&escape_html(&person.name));
            let labels: Vec<_> = person
                .affiliations
                .iter()
                .map(|id| {
                    numbers
                        .entry(id.as_str())
                        .or_insert_with(|| {
                            numbered.push(id.as_str());
                            numbered.len()
                        })
                        .to_string()
                })
                .chain(person.email.iter().map(|_| "*".into()))
                .collect();
            if !labels.is_empty() {
                write!(html, "<sup>{}</sup>", labels.join(",")).unwrap();
            }
        }
        html.push_str("</p>");
    }
    let affiliations: HashMap<_, _> = authors
        .affiliations
        .iter()
        .map(|(id, name)| (id.as_str(), name))
        .collect();
    for (index, id) in numbered.into_iter().enumerate() {
        write!(
            html,
            "<p><sup>{}</sup> {}</p>",
            index + 1,
            escape_html(&affiliations[id])
        )
        .unwrap();
    }
    for person in &authors.people {
        if let Some(email) = &person.email {
            let email = escape_html(email);
            write!(
                html,
                r#"<p><sup>*</sup> {} <a href="mailto:{email}">{email}</a></p>"#,
                escape_html(&person.name)
            )
            .unwrap();
        }
    }
    html.push_str("</section>");
    html
}

#[cfg(test)]
mod tests {
    use crate::engine::document_html::render_html_with_page_breaks;

    #[test]
    fn shared_affiliations_are_numbered_by_first_use_and_export_is_safe() {
        let source = r#"<authors>
<author name="Sam Lee" affiliations="lab" />
<author name="Chen &amp; Li" affiliations="uni, lab" email="chen@example.org" />

<affiliation id="uni" name="Example University" />
<affiliation id="lab" name="Example Institute" />
</authors>"#;
        let html = render_html_with_page_breaks(source).unwrap();
        assert!(
            html.contains("Sam Lee<sup>1</sup>, Chen &amp; Li<sup>2,1,*</sup>"),
            "{html}"
        );
        assert!(html.contains("<sup>1</sup> Example Institute"), "{html}");
        assert!(html.contains("<sup>2</sup> Example University"), "{html}");
        assert!(html.contains(r#"href="mailto:chen@example.org""#), "{html}");
        let invalid = source.replace("affiliations=\"lab\"", "affiliations=\"missing\"");
        let html = render_html_with_page_breaks(&invalid).unwrap();
        assert!(
            html.contains("&lt;authors&gt;") && !html.contains("data-paper-authors"),
            "{html}"
        );
    }
}
