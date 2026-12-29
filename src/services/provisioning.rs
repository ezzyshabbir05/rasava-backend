use rand::Rng;

const TEMP_PW_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

/// Cryptographically random temporary password formatted `Rsv-XXXX-XXXX`.
pub fn generate_temp_password() -> String {
    let mut rng = rand::thread_rng();
    let mut chunk = |n: usize| -> String {
        (0..n)
            .map(|_| {
                let idx = rng.gen_range(0..TEMP_PW_ALPHABET.len());
                TEMP_PW_ALPHABET[idx] as char
            })
            .collect()
    };
    format!("Rsv-{}-{}", chunk(4), chunk(4))
}

/// Generates a clean login email `<slug>-<4digits>@<domain>` from the restaurant name.
pub fn generate_owner_email(business_name: &str, domain: &str) -> String {
    let mut slug: String = business_name
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-');
    let short_slug = if slug.is_empty() {
        "restaurant".to_string()
    } else {
        slug.chars().take(24).collect()
    };
    let mut rng = rand::thread_rng();
    let suffix: u16 = rng.gen_range(1000..=9999);
    let clean_domain = domain.trim().trim_start_matches('@').to_ascii_lowercase();
    let final_domain = if clean_domain.is_empty() { "rasava.in" } else { &clean_domain };
    format!("{short_slug}-{suffix}@{final_domain}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_temp_passwords_and_email() {
        let pw = generate_temp_password();
        assert!(pw.starts_with("Rsv-"));
        assert_eq!(pw.len(), 13);

        let email = generate_owner_email("Spice Garden & Grill!", "rasava.in");
        assert!(email.starts_with("spice-garden-grill-"));
        assert!(email.ends_with("@rasava.in"));
    }
}
