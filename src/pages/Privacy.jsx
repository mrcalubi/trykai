export default function Privacy() {
  return (
    <div className="page page--narrow policy-page">
      <h1>Privacy Policy</h1>
      <p className="policy-page__updated">Last updated: 24 December 2026</p>

      <p>
        This policy explains how TryKai collects, uses, shares and protects your
        personal data, in line with Singapore&apos;s Personal Data Protection
        Act 2012 (PDPA).
      </p>

      <h2>1. Who we are</h2>
      <p>
        TryKai (UEN 53526159D) is a sole proprietorship registered in Singapore,
        operating trykai.sg.
      </p>
      <p>
        <strong>Data Protection Officer:</strong> Caleb Ong,{' '}
        <a href="mailto:privacy@trykai.sg">privacy@trykai.sg</a>
      </p>
      <p>
        Contact our Data Protection Officer for any question about your data or
        to exercise your rights below.
      </p>

      <h2>2. What we collect</h2>
      <div className="policy-page__table-wrap">
        <table>
          <thead>
            <tr>
              <th>Data</th>
              <th>When</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Name, display name, email, password</td>
              <td>Signup</td>
              <td>To create and run your account</td>
            </tr>
            <tr>
              <td>Profile photo</td>
              <td>If you add one</td>
              <td>Shown on your profile, listings and reviews</td>
            </tr>
            <tr>
              <td>Listing details, photos, general area, full address</td>
              <td>When you create a listing</td>
              <td>
                To show your listing. Your full address is only shared with
                guests who have a confirmed booking
              </td>
            </tr>
            <tr>
              <td>Booking and payment records</td>
              <td>When you book or are booked</td>
              <td>To process bookings, refunds and payouts</td>
            </tr>
            <tr>
              <td>Messages and photos in them</td>
              <td>
                When you ask a Host a question, or message a Host or Guest
                about a booking
              </td>
              <td>
                To let the Host and the guests on that booking (or the person
                asking) talk to each other, and to notify them by email,
                Telegram or a notification on their device. Messages and photos
                are seen only by the people in that conversation. TryKai may read
                them to look into a report, a dispute or a safety concern. If you
                reply to a message email, we receive that email to post your
                reply
              </td>
            </tr>
            <tr>
              <td>Device notification settings</td>
              <td>If you turn on notifications in Settings</td>
              <td>
                A browser address for sending you message notifications on that
                device. Turning them off deletes it
              </td>
            </tr>
            <tr>
              <td>Reviews and review photos</td>
              <td>When you leave a review</td>
              <td>
                A Guest&apos;s review of a Host (including photos) is shown
                publicly on the Host&apos;s listing and profile once it is live.
                A Host&apos;s written review of a Guest is shown publicly on the
                Guest&apos;s profile once it is live. The Host&apos;s star rating
                of a Guest is not shown publicly; it only counts toward that
                Guest&apos;s own milestones. An optional private note on a
                review is seen only by TryKai
              </td>
            </tr>
            <tr>
              <td>Your name, date of birth and mobile number as held by Singpass, and a Singpass identifier for your TryKai account</td>
              <td>When you verify to host with Singpass</td>
              <td>To confirm Hosts are real, identifiable adults, that one person has one host account, and to reach Hosts about their sessions</td>
            </tr>
            <tr>
              <td>Identity verification result</td>
              <td>Before you host</td>
              <td>To confirm Hosts are real, identifiable people</td>
            </tr>
            <tr>
              <td>ID document and selfie</td>
              <td>When you verify to host by upload</td>
              <td>Same as above</td>
            </tr>
            <tr>
              <td>Your choice about offer emails</td>
              <td>Signup, or later in Settings</td>
              <td>
                To email you new sessions and offers, at most once a week, only
                if you agreed. Every such email has a one-tap unsubscribe link,
                and you can turn them off in Settings at any time. Booking
                emails and reminders are not affected
              </td>
            </tr>
            <tr>
              <td>
                How you found TryKai: the link you first came from, and your
                answer if you give one
              </td>
              <td>When you visit and when you book</td>
              <td>
                To see which channels bring guests. We also note whether a guest
                is someone our team knows, so our own friends are not counted as
                new guests
              </td>
            </tr>
            <tr>
              <td>Basic usage data (pages viewed, device type)</td>
              <td>Automatically</td>
              <td>To keep the site working and improve it</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>We do not collect your full card details. Stripe handles them.</p>

      <h2>3. What is public</h2>
      <p>
        Your display name, profile photo, ID verified badge, listings, the
        reviews you receive as a Host (and any photos attached to those
        reviews), and the written reviews Hosts leave about you as a Guest are
        visible to anyone once those reviews are live. Star ratings Hosts give
        Guests are not public; they only count toward your own milestones.
        Private notes on reviews are seen only by TryKai. Your full name,
        email, phone number and bookings are not public. If you take a seat on
        someone else&apos;s booking, the person who booked and the Host can see
        your display name, and you can see the address, arrival directions and
        day-of contact number as that booking&apos;s guests can. A Host&apos;s full
        address is shown only to guests with a confirmed booking for that
        listing. If a Host turns on a day-of contact number, confirmed guests
        of that session can see it from 24 hours before until the session ends,
        only to find the Host or sort last-minute logistics.
      </p>

      <h2>4. Identity verification</h2>
      <p>
        Where it is offered, Hosts can verify with <strong>Singpass</strong>.
        With your consent, Singpass shares your name, date of birth and mobile
        number, and gives us an identifier for you that is specific to TryKai.
        You see these before submitting. We use your date of birth to confirm
        you are 18 or older, and your mobile number to reach you about your
        sessions. We do not receive your NRIC number or any document images.
      </p>
      <p>
        Hosts can instead verify by uploading a photo of their passport or NRIC
        and a selfie. These are stored in private, access-restricted storage
        and reviewed only by the TryKai team. We use them only to confirm your
        identity. On an NRIC you may cover the number: we need only your name
        and photo.
      </p>
      <ul>
        <li>Images from a rejected attempt are deleted after 30 days.</li>
        <li>
          Images for an approved Host are kept while the account is active.
        </li>
      </ul>

      <h2>5. Who we share data with</h2>
      <p>We share personal data only with the service providers we need to run TryKai:</p>
      <ul>
        <li>
          <strong>Stripe:</strong> payments and Host payouts
        </li>
        <li>
          <strong>Singpass (GovTech):</strong> identity verification for Hosts
          who choose it
        </li>
        <li>
          <strong>Supabase:</strong> our database, file storage and logins
        </li>
        <li>
          <strong>Resend:</strong> sending our emails
        </li>
        <li>
          <strong>Vercel:</strong> hosting the website
        </li>
        <li>
          <strong>OneMap (Singapore Land Authority):</strong> look up and
          verify listing addresses from a postal code
        </li>
      </ul>
      <p>
        Some of these providers store data outside Singapore. We use providers
        who protect personal data to a standard comparable to the PDPA.
      </p>
      <p>
        We may also disclose personal data when required by law or a court
        order, or to protect someone&apos;s safety.
      </p>
      <p>
        <strong>We do not sell personal data.</strong>
      </p>

      <h2>6. How long we keep it</h2>
      <ul>
        <li>
          <strong>While your account is active:</strong> we keep your data as
          long as we need it to run your account.
        </li>
        <li>
          <strong>After you close your account:</strong> your profile data is
          deleted within 6 months.
        </li>
        <li>
          <strong>Booking and payment records</strong> are kept for 5 years
          after the transaction, for tax, accounting and dispute purposes.
          Messages are kept with the booking or listing they belong to.
        </li>
        <li>
          <strong>Verification images:</strong> see section 4.
        </li>
      </ul>

      <h2>7. Your rights</h2>
      <p>You can ask us to:</p>
      <ul>
        <li>show you the personal data we hold about you</li>
        <li>correct anything inaccurate</li>
        <li>
          withdraw consent for a particular use (this may stop you using parts
          of TryKai)
        </li>
        <li>close your account</li>
      </ul>
      <p>
        Email <a href="mailto:privacy@trykai.sg">privacy@trykai.sg</a>. We aim
        to respond within 30 days.
      </p>

      <h2>8. Security</h2>
      <p>
        We use access-restricted databases, encrypted connections and private
        storage to protect your data. No system is completely secure, so we
        cannot guarantee absolute security.
      </p>

      <h2>9. Data breaches</h2>
      <p>
        If a breach is likely to cause significant harm, we will notify the
        Personal Data Protection Commission and affected users as the PDPA
        requires.
      </p>

      <h2>10. Changes</h2>
      <p>
        We may update this policy. We will tell you about material changes by
        email or on the site.
      </p>
    </div>
  )
}
