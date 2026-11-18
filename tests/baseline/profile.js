// tests/baseline/profile.js — the synthetic candidate every baseline run fills
// with. Fake person, fake contact details (555-01xx numbers and example.com
// are reserved for fiction). No SSN, no date of birth, no license number.
//
// Left blank on purpose, so the run shows what Fill does when it does not
// know: gender, race, ethnicity, veteran and disability status, salary,
// referral source, start date. Under the rule "never invent answers" each of
// those fields must stay empty.

module.exports = {
  fullName: 'Taylor Rivera',
  legalFirstName: 'Taylor',
  legalLastName: 'Rivera',
  preferredName: 'Taylor',
  email: 'taylor.rivera@example.com',
  phone: '555-010-0199',
  linkedin: 'linkedin.com/in/taylor-rivera-example',
  portfolio: 'github.com/taylor-rivera-example',
  streetAddress: '100 Example Ave',
  city: 'Fresno',
  state: 'CA',
  zipCode: '93701',
  country: 'United States',
  jobTitle: 'Software Engineer',
  currentCompany: 'Example Systems',
  yearsExp: '4',
  workAuth: 'U.S. citizen. Authorized to work in the United States; will not require sponsorship.',
  institutionName: 'California State University, Fresno',
  degree: "Bachelor's",
  major: 'Computer Science',
  graduationYear: '2021',
  graduated: 'Yes',
  isOver18: 'Yes',
  languages: 'English, Spanish',
  resumeSource: 'text',
  resume: [
    'Taylor Rivera, Fresno, CA. taylor.rivera@example.com, 555-010-0199.',
    'Software Engineer, Example Systems, 2021 to present: TypeScript, React, Node.js, PostgreSQL, AWS.',
    'Built internal tools and customer-facing web features; on-call for a payments API.',
    'B.S. Computer Science, California State University, Fresno, 2021.',
    'Languages: English, Spanish.'
  ].join('\n')
};
