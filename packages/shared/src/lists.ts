/**
 * The lists members pick from when setting up a profile (owner, 20 Nov 2026): occupations (also for parents),
 * education levels, hobbies and spoken languages. Occupations, hobbies and languages are stored in English, as the
 * words themselves (search matches them and older free-text values still read); their labels are catalogue texts
 * `option.<list>.<slug>`, so the member sees them in their language. Education is a closed list stored as a key.
 * Drafts for the owner and the translator to review.
 */

export const OCCUPATIONS = [
  'Accountant', 'Actor', 'Administrative officer', 'Agricultural officer', 'Air traffic controller',
  'Architect', 'Army officer', 'Artist', 'Auditor', 'Banker',
  'Bank officer', 'Beautician', 'Biomedical scientist', 'Business analyst', 'Business owner',
  'Cabin crew', 'Carpenter', 'Cashier', 'Chartered accountant', 'Chef',
  'Chemist', 'Civil engineer', 'Civil servant', 'Clerk', 'Consultant',
  'Content creator', 'Customer service officer', 'Data analyst', 'Data scientist', 'Dentist',
  'Designer', 'Doctor', 'Driver', 'Economist', 'Electrical engineer',
  'Electrician', 'Electronics engineer', 'Engineer', 'Entrepreneur', 'Event planner',
  'Farmer', 'Fashion designer', 'Financial analyst', 'Firefighter', 'Fisherman',
  'Flight engineer', 'Freelancer', 'Graphic designer', 'Hotel manager', 'HR manager',
  'Insurance agent', 'Interior designer', 'IT professional', 'Journalist', 'Judge',
  'Lab technician', 'Lawyer', 'Lecturer', 'Librarian', 'Logistics officer',
  'Machine operator', 'Manager', 'Marketing executive', 'Marketing manager', 'Mechanic',
  'Mechanical engineer', 'Medical officer', 'Midwife', 'Musician', 'Navy officer',
  'Nurse', 'Office assistant', 'Optometrist', 'Pharmacist', 'Photographer',
  'Physiotherapist', 'Pilot', 'Plumber', 'Police officer', 'Politician',
  'Principal', 'Professor', 'Project manager', 'Property developer', 'Psychologist',
  'Quality assurance engineer', 'Quantity surveyor', 'Real estate agent', 'Receptionist', 'Researcher',
  'Retail manager', 'Sales executive', 'Sales manager', 'Scientist', 'Seafarer',
  'Secretary', 'Security officer', 'Shop owner', 'Social worker', 'Software developer',
  'Software engineer', 'Soldier', 'Student', 'Supervisor', 'Surgeon',
  'Surveyor', 'Tailor', 'Teacher', 'Technician', 'Tour guide',
  'Translator', 'UX designer', 'Veterinarian', 'Web developer', 'Writer',
  'Not working', 'Other',
] as const;

/** Parents' professions: the occupations plus a few that only describe a parent. */
export const PARENT_OCCUPATIONS = [...OCCUPATIONS, 'Homemaker', 'Retired', 'Passed away'] as const;

export const EDUCATION_LEVELS = [
  'ordinary_level', 'advanced_level', 'vocational', 'diploma', 'bachelors',
  'professional', 'masters', 'doctorate', 'other',
] as const;
export type EducationLevel = (typeof EDUCATION_LEVELS)[number];

export const HOBBIES = [
  'Reading', 'Writing', 'Travel', 'Cooking', 'Baking', 'Music',
  'Singing', 'Dancing', 'Movies', 'Photography', 'Art & design', 'Painting',
  'Gardening', 'Hiking', 'Cycling', 'Running', 'Swimming', 'Yoga',
  'Fitness', 'Cricket', 'Football', 'Badminton', 'Tennis', 'Chess',
  'Board games', 'Video games', 'Volunteering', 'Meditation', 'Spirituality', 'Pets',
  'Nature', 'Fishing', 'Camping', 'Technology', 'Learning languages', 'Fashion',
  'Crafts', 'Food & dining', 'Theatre', 'Podcasts',
] as const;

/** Spoken languages; the first twelve were the app's original suggestions. */
export const SPOKEN_LANGUAGES = [
  'Sinhala', 'Tamil', 'English', 'Hindi', 'Arabic', 'French',
  'German', 'Italian', 'Japanese', 'Korean', 'Malay', 'Urdu',
  'Bengali', 'Chinese (Mandarin)', 'Cantonese', 'Dhivehi', 'Dutch', 'Filipino',
  'Greek', 'Gujarati', 'Hebrew', 'Indonesian', 'Kannada', 'Malayalam',
  'Marathi', 'Nepali', 'Pali', 'Persian', 'Polish', 'Portuguese',
  'Punjabi', 'Russian', 'Sanskrit', 'Spanish', 'Swedish', 'Telugu',
  'Thai', 'Turkish', 'Ukrainian', 'Vietnamese',
] as const;

/**
 * Caste or community (owner, 7 Dec 2026, D-R2): one list for profile setup and the Discover filter. A developer's draft
 * for the owner, the Sinhala reviewer and the lawyer to check (LEGAL-REVIEW item 4). The stored value is the English
 * word; a value outside the list (typed before the list existed, or under "Other") is kept and shown as written, and
 * the filter still matches it exactly (case aside).
 */
export const CASTES = [
  'Govigama', 'Karava', 'Salagama', 'Durava', 'Navandanna', 'Wahumpura', 'Bathgama', 'Berava', 'Hunu', 'Hena',
  'Kumbal', 'Vellalar', 'Karaiyar', 'Koviyar', 'Mukkuvar', 'Thimilar',
] as const;

/** The catalogue key part for a list value: "Civil engineer" → civil_engineer. */
export const listKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** The list's own spelling of a value typed or stored differently ("software ENGINEER" → "Software engineer"), else the value. */
export function canonical(list: readonly string[], raw: string): string {
  const key = listKey(raw);
  return list.find((entry) => listKey(entry) === key) ?? raw.trim();
}
