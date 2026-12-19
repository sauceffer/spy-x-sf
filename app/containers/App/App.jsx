import {lazy, Suspense, useEffect, useMemo, useState} from 'react';
import {Helmet} from 'react-helmet';
import {Link, Route, Switch} from 'react-router-dom';
import {css} from 'emotion';
import i18n, {i18nInit} from '@app/i18n';
import {ToastContainer} from 'react-toastify';
import {DarkModeSwitch} from 'react-toggle-dark-mode';
import {Col, Container, Input, Row} from 'reactstrap';
import {auth, database} from '@services/realtime';
import {DARK, LIGHT} from '@app/consts';
import {useLanguage} from '@selectors/language';
import {useTranslations} from '@selectors/translations';
import {useUserId} from '@selectors/userId';
import {useTranslationsImportTime} from '@selectors/translationsImportTime';
import useDarkMode from '@hooks/useDarkMode';
import {logEvent} from '@utils/analytics';

import SpinnerModal from '@components/SpinnerModal/SpinnerModal';
import SpyIcon from '@components/SpyIcon/SpyIcon';
import Localized from '@components/Localized/Localized';

const LoadableSettings = lazy(() => import('@containers/Settings/Settings'));
const LoadableGame = lazy(() => import('@containers/Game/Game'));
const LoadableJoinRoom = lazy(() => import('@containers/JoinRoom/JoinRoom'));

const APP_NAME = 'SPY X SF';

const capitalize = (s, locale) =>
  s.replace(/^./u, c => c.toLocaleUpperCase(locale));

export const App = () => {
  const [loading, setLoading] = useState(true);
  const [, setUserId] = useUserId();
  const [language, setLanguage] = useLanguage();
  const [translations, setTranslations] = useTranslations();
  const translationsImportTime = useTranslationsImportTime();
  const darkMode = useDarkMode();

  const changeLanguage = (newLanguage) => {
    i18n.changeLanguage(newLanguage);
    setLanguage(newLanguage);
  };

  const importTranslations = async () => {
    // imported less than 6 hours ago
    if (translationsImportTime && Date.now() - translationsImportTime < 6 * 60 * 60 * 1000) return null;

    const translationsSnapshot = await database.ref('translations').once('value');
    setTranslations(translationsSnapshot.val() || {});
  };

  const translationLanguagesCount = useMemo(() => {
    return Object.keys(translations).reduce((acc, lang) => {
      const [id] = lang.split('-');
      acc[id] = (acc[id] || 0) + 1;
      return acc;
    }, {});
  }, [translations]);

  const getLanguageName = (langId) => {
    const [id] = langId.split('-');
    const finalId = translationLanguagesCount[id] === 1 ? id : langId;
    try {
      const formatter = new Intl.DisplayNames([id], { type: 'language' });
      return capitalize(formatter.of(finalId));
    } catch (e) {
      return finalId;
    }
  };

  useEffect(() => {
    i18nInit.then(() => {
      if (!language) {
        changeLanguage(i18n.language);
      }
      setLoading(false);
    });
    auth.signInAnonymously()
      .then((authUser) => {
        setUserId(authUser.user.uid);
        return importTranslations();
      })
      .catch((err) => {
        // Keep the UI usable even if the realtime server is briefly unreachable.
        console.error('Unable to connect to the game server', err); // eslint-disable-line no-console
        setLoading(false);
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    logEvent('THEME', darkMode.isDarkMode ? 'dark' : 'light');
    if (darkMode.isDarkMode) {
      document.body.classList.add('bootstrap-dark');
    } else {
      document.body.classList.remove('bootstrap-dark');
    }
  }, [darkMode.isDarkMode]);

  if (loading) return null;

  return (
    <Container className={styles.container}>
      <Helmet
        defaultTitle={APP_NAME}
        titleTemplate={`%s | ${APP_NAME}`}
      >
        <html lang={language ? language.split('-')[0] : 'th'} />
        <meta name="description" content="SPY X SF — เกมปาร์ตี้สายลับออนไลน์ เล่นฟรีกับเพื่อนได้ทันที" />
      </Helmet>
      <Row className="justify-content-center">
        <Col xs={12} md={8} lg={6}>
          <Row className="align-items-center justify-content-center">
            <Col xs="8" sm="3" className={`${styles.topItems} text-left`}>
              <Link to="/" className={styles.brand} aria-label={APP_NAME}>
                <SpyIcon />
                <span className={styles.brandText}>
                  SPY <span className={styles.brandX}>X</span> SF
                </span>
              </Link>
            </Col>
            <Col xs="4" sm="2" className={`${styles.topItems} text-right`}>
              <DarkModeSwitch
                onChange={darkMode.toggle}
                checked={darkMode.isDarkMode}
                sunColor={DARK}
                moonColor={LIGHT}
                size={24}
              />
            </Col>
            <Col xs="12" sm="7" className={`${styles.topItems} text-center`}>
              <Input type="select" name="languages" id="languages" value={language} onChange={(evt) => changeLanguage(evt.target.value)}>
                {Object.entries(translations).map(([id, progress]) =>
                  <option key={id} value={id}>{getLanguageName(id)} ({progress || 0}%)</option>
                )}
              </Input>
            </Col>
          </Row>
          <Suspense fallback={<SpinnerModal />}>
            <Switch>
              <Route exact path="/settings" component={LoadableSettings} />
              <Route exact path="/join" component={LoadableJoinRoom} />
              <Route exact path="/join/:roomId" component={LoadableJoinRoom} />
              <Route exact path="/" component={LoadableGame} />
            </Switch>
          </Suspense>
          <Row className={`${styles.footer} text-secondary`}>
            <Col className="text-center">
              <Row>
                <Col>
                  <span className={styles.footerBrand}>{APP_NAME}</span>
                  {' — '}
                  <Localized name="interface.brand_tagline" />
                </Col>
              </Row>
              <Row>
                <Col>
                  <Localized name="interface.footer_credits" />
                </Col>
              </Row>
              <Row>
                <Col>
                  <Localized name="interface.footer_open_source" />
                  {' '}
                  <a target="_blank" href="https://github.com/adrianocola/spyfall" rel="noreferrer">github.com/adrianocola/spyfall</a>
                </Col>
              </Row>
            </Col>
          </Row>
        </Col>
      </Row>
      <ToastContainer />
    </Container>
  );
};

const styles = {
  container: css({
    paddingTop: 50,
  }),
  topItems: css({
    marginTop: 10,
  }),
  brand: css({
    display: 'inline-flex',
    alignItems: 'center',
    fontWeight: 700,
    fontSize: '1.1rem',
    letterSpacing: 1.2,
    whiteSpace: 'nowrap',
    textDecoration: 'none',
    '&:hover': {
      textDecoration: 'none',
    },
  }),
  brandText: css({
    marginLeft: 2,
  }),
  brandX: css({
    color: '#e63946',
    fontWeight: 700,
  }),
  footer: css({
    marginTop: 40,
    marginBottom: 30,
    fontSize: '0.8rem',
  }),
  footerBrand: css({
    fontWeight: 700,
    letterSpacing: 1,
  }),
};

export default App;
