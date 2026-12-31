import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { LockOutlined } from '@mui/icons-material';
import {
  Alert,
  Autocomplete,
  Avatar,
  Box,
  Button,
  Paper,
  Stack,
  TextField,
  Typography
} from '@mui/material';
import { useAuth } from '../auth/AuthContext.jsx';

const slides = [
  {
    letter: 'A',
    title: 'Observe every operation.',
    description: 'Live device data remains visible with a value and timestamp for every parameter.'
  },
  {
    letter: 'B',
    title: 'Understand the historical record.',
    description: 'Explore original historian data across the plants you are authorized to access.'
  },
  {
    letter: 'C',
    title: 'Act on meaningful alerts.',
    description: 'Separate current operational alerts from the complete recorded alert history.'
  }
];

const defaultCarouselImage =
  'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=1800&q=85';
const roles = ['user', 'admin', 'operator'];

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState(null);
  const [slideIndex, setSlideIndex] = useState(0);
  const { control, register, handleSubmit, formState } = useForm({
    defaultValues: { userName: '', password: '', role: '' }
  });
  const slide = slides[slideIndex];
  const carouselImage = import.meta.env.VITE_LOGIN_CAROUSEL_IMAGE_URL || defaultCarouselImage;

  useEffect(() => {
    const timer = window.setInterval(
      () => setSlideIndex((index) => (index + 1) % slides.length),
      5500
    );
    return () => window.clearInterval(timer);
  }, []);

  const onSubmit = async (values) => {
    setError(null);
    try {
      await login(values);
      navigate('/', { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    }
  };

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        p: { xs: 1.5, md: 4 },
        bgcolor: '#edf4f8'
      }}
    >
      <Paper
        elevation={0}
        sx={{
          width: '100%',
          maxWidth: 1120,
          overflow: 'hidden',
          border: 1,
          borderColor: 'divider'
        }}
      >
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', md: 'minmax(380px, 0.9fr) minmax(420px, 1.1fr)' },
            minHeight: { md: 630 }
          }}
        >
          <Box
            sx={{
              p: { xs: 3, md: 5 },
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center'
            }}
          >
            <Box
              component="img"
              src="/company-logo-placeholder.svg"
              alt="Company logo"
              sx={{ height: 44, width: 'fit-content', mb: 5 }}
            />
            <Stack alignItems="flex-start" spacing={1} sx={{ mb: 3 }}>
              <Avatar sx={{ bgcolor: 'primary.main', width: 52, height: 52 }}>
                <LockOutlined />
              </Avatar>
              <Typography variant="h4" fontWeight={800}>
                Welcome back
              </Typography>
              <Typography color="text.secondary">Sign in to Central Historian.</Typography>
            </Stack>
            <Box component="form" onSubmit={handleSubmit(onSubmit)} noValidate>
              <Stack spacing={2}>
                {error && <Alert severity="error">{error}</Alert>}
                <TextField
                  label="Username"
                  autoComplete="username"
                  required
                  {...register('userName', { required: true })}
                />
                <TextField
                  label="Password"
                  type="password"
                  autoComplete="current-password"
                  required
                  {...register('password', { required: true })}
                />
                <Controller
                  name="role"
                  control={control}
                  rules={{ required: true }}
                  render={({ field }) => (
                    <Autocomplete
                      options={roles}
                      value={field.value || null}
                      onChange={(_event, value) => field.onChange(value ?? '')}
                      renderInput={(params) => (
                        <TextField
                          {...params}
                          label="Role"
                          required
                          helperText="Choose user, admin, or operator."
                        />
                      )}
                    />
                  )}
                />
                <Button
                  type="submit"
                  size="large"
                  variant="contained"
                  disabled={formState.isSubmitting}
                >
                  {formState.isSubmitting ? 'Signing in...' : 'Sign in'}
                </Button>
              </Stack>
            </Box>
          </Box>
          <Box
            sx={{
              minHeight: { xs: 360, md: 'auto' },
              color: 'common.white',
              position: 'relative',
              display: 'flex',
              alignItems: 'flex-end',
              p: { xs: 3, md: 5 },
              backgroundImage: `linear-gradient(180deg, rgba(5, 28, 45, 0.08), rgba(5, 28, 45, 0.92)), url(${carouselImage})`,
              backgroundPosition: 'center',
              backgroundSize: 'cover'
            }}
          >
            <Box key={slide.letter} sx={{ animation: 'fadeIn 420ms ease-out' }}>
              <Typography variant="overline" letterSpacing={3}>
                CENTRAL HISTORIAN / {slide.letter}
              </Typography>
              <Typography variant="h3" fontWeight={800} sx={{ maxWidth: 480, mt: 1 }}>
                {slide.title}
              </Typography>
              <Typography sx={{ maxWidth: 450, mt: 2, color: 'rgba(255,255,255,0.85)' }}>
                {slide.description}
              </Typography>
              <Stack direction="row" spacing={1} sx={{ mt: 4 }}>
                {slides.map((item, index) => (
                  <Button
                    key={item.letter}
                    aria-label={`Show slide ${item.letter}`}
                    onClick={() => setSlideIndex(index)}
                    sx={{
                      minWidth: 28,
                      width: 28,
                      height: 6,
                      p: 0,
                      bgcolor: index === slideIndex ? 'common.white' : 'rgba(255,255,255,0.45)',
                      '&:hover': { bgcolor: 'common.white' }
                    }}
                  />
                ))}
              </Stack>
            </Box>
          </Box>
        </Box>
      </Paper>
    </Box>
  );
}
